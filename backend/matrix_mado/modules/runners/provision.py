"""Provision a real Azure VM that runs as a self-hosted Matrix runner.

Uses the customer's Service Principal (from a saved cloud connection) to:
  1. Ensure RG `rg-matrix-runners-<region>` exists
  2. Ensure VNet `matrix-runners-vnet` + subnet `default` (idempotent — shared
     across runners in the same region)
  3. Ensure NSG `matrix-runners-nsg` with `allow-ssh` rule
  4. Create per-runner public IP, NIC
  5. Generate an ed25519 SSH key pair (kept in the in-memory registry —
     printed nowhere; Slice 12.D follow-up stores it Fernet-encrypted)
  6. Create the Ubuntu 22.04 LTS VM with a cloud-init `custom_data` that
     installs terraform 1.9 to /usr/local/bin/terraform

The function is SYNCHRONOUS and runs in a background thread (FastAPI calls
it via ``asyncio.to_thread``). The whole flow typically completes in
60-120 seconds. Progress is reported by updating the registry's
``last_step`` after each Azure API call so the UI can poll
``GET /api/runners/{id}`` and stream the step text.

Idempotency: every "ensure" helper checks-then-creates. Re-running on a
partially-provisioned customer sub picks up where it left off.
"""
from __future__ import annotations

import base64
import textwrap
import time

import structlog

from ..cloud_connect import storage as cc_storage
from ..cloud_connect.schemas import AzureSpAuth
from . import registry

log = structlog.get_logger(__name__)


_TF_VERSION = "1.9.0"
_VM_USERNAME = "matrix"
_UBUNTU_IMAGE = {
    "publisher": "Canonical",
    "offer": "ubuntu-24_04-lts",
    "sku": "server",
    "version": "latest",
}
# Fallback to 22.04 if the 24.04 SKU isn't available in the region (some
# older subs / regions only have 22.04). Tried in order.
_UBUNTU_IMAGE_FALLBACK = {
    "publisher": "Canonical",
    "offer": "0001-com-ubuntu-server-jammy",
    "sku": "22_04-lts-gen2",
    "version": "latest",
}


def _credential(auth: AzureSpAuth):
    from azure.identity import ClientSecretCredential

    return ClientSecretCredential(
        tenant_id=auth.tenant_id,
        client_id=auth.client_id,
        client_secret=auth.client_secret,
    )


def _gen_ssh_keypair() -> tuple[str, str]:
    """Return (public_key_openssh, private_key_pem). Uses ed25519 because
    Azure's azurerm_linux_virtual_machine accepts SSH public keys in
    OpenSSH format and ed25519 keys are small + fast to generate."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ed25519

    priv = ed25519.Ed25519PrivateKey.generate()
    pub_openssh = priv.public_key().public_bytes(
        encoding=serialization.Encoding.OpenSSH,
        format=serialization.PublicFormat.OpenSSH,
    ).decode("ascii")
    priv_pem = priv.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.OpenSSH,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("ascii")
    return pub_openssh + " matrix-runner", priv_pem


def _cloud_init(runner_id: str) -> str:
    """Bash cloud-init that installs terraform on first boot. Logs a
    breadcrumb file so the UI can later confirm bootstrap completed."""
    script = textwrap.dedent(
        f"""\
        #!/bin/bash
        set -euo pipefail
        exec > >(tee /var/log/matrix-bootstrap.log) 2>&1
        echo "[matrix] runner {runner_id} — bootstrap starting at $(date -u)"
        export DEBIAN_FRONTEND=noninteractive
        apt-get update -y
        apt-get install -y unzip curl ca-certificates jq
        cd /tmp
        curl -fsSL "https://releases.hashicorp.com/terraform/{_TF_VERSION}/terraform_{_TF_VERSION}_linux_amd64.zip" -o tf.zip
        unzip -o tf.zip -d /usr/local/bin
        chmod +x /usr/local/bin/terraform
        /usr/local/bin/terraform version
        echo "[matrix] bootstrap complete at $(date -u)" > /var/log/matrix-bootstrap.done
        """
    )
    return base64.b64encode(script.encode("utf-8")).decode("ascii")


# ── Idempotent ensure helpers ──────────────────────────────────────────


def _ensure_resource_group(rmc, name: str, region: str) -> None:
    try:
        rmc.resource_groups.get(name)
        log.info("runners.rg.exists", rg=name)
        return
    except Exception:
        pass
    log.info("runners.rg.create", rg=name, region=region)
    rmc.resource_groups.create_or_update(
        name,
        {"location": region, "tags": {"managed_by": "matrix", "purpose": "self-hosted-runner"}},
    )


def _ensure_vnet(nmc, *, rg: str, name: str, region: str) -> str:
    """Returns subnet id. Uses typed models — azure-mgmt-network v31+
    stopped auto-flattening snake_case dicts, so the raw-dict payload
    reached ARM as top-level `address_space` and got rejected with
    `Could not find member 'address_space' on object of type
    'ResourceDefinition'`. Same class of bug as the VM path below."""
    from azure.mgmt.network.models import VirtualNetwork, AddressSpace, Subnet
    try:
        existing = nmc.virtual_networks.get(rg, name)
        log.info("runners.vnet.exists", vnet=name)
        subnet = next(iter(existing.subnets), None)
        if subnet is not None:
            return subnet.id
    except Exception:
        pass
    log.info("runners.vnet.create", vnet=name)
    poller = nmc.virtual_networks.begin_create_or_update(
        rg, name,
        VirtualNetwork(
            location=region,
            address_space=AddressSpace(address_prefixes=["10.42.0.0/16"]),
            subnets=[Subnet(name="default", address_prefix="10.42.1.0/24")],
            tags={"managed_by": "matrix"},
        ),
    )
    result = poller.result()
    return result.subnets[0].id


def _ensure_nsg(nmc, *, rg: str, name: str, region: str) -> str:
    from azure.mgmt.network.models import NetworkSecurityGroup, SecurityRule
    try:
        existing = nmc.network_security_groups.get(rg, name)
        log.info("runners.nsg.exists", nsg=name)
        return existing.id
    except Exception:
        pass
    log.info("runners.nsg.create", nsg=name)
    poller = nmc.network_security_groups.begin_create_or_update(
        rg, name,
        NetworkSecurityGroup(
            location=region,
            security_rules=[
                SecurityRule(
                    name="allow-ssh",
                    priority=1000,
                    direction="Inbound",
                    access="Allow",
                    protocol="Tcp",
                    source_address_prefix="*",
                    source_port_range="*",
                    destination_address_prefix="*",
                    destination_port_range="22",
                ),
            ],
            tags={"managed_by": "matrix"},
        ),
    )
    return poller.result().id


def _create_public_ip(nmc, *, rg: str, name: str, region: str) -> tuple[str, str | None]:
    """Returns (id, address). Address may be None until VM is allocated;
    we re-fetch after the NIC binds it."""
    from azure.mgmt.network.models import PublicIPAddress, PublicIPAddressSku
    poller = nmc.public_ip_addresses.begin_create_or_update(
        rg, name,
        PublicIPAddress(
            location=region,
            sku=PublicIPAddressSku(name="Standard"),
            public_ip_allocation_method="Static",
            tags={"managed_by": "matrix"},
        ),
    )
    result = poller.result()
    return result.id, result.ip_address


def _create_nic(
    nmc, *, rg: str, name: str, region: str,
    subnet_id: str, public_ip_id: str, nsg_id: str,
) -> str:
    from azure.mgmt.network.models import (
        NetworkInterface, NetworkInterfaceIPConfiguration,
        Subnet, PublicIPAddress, NetworkSecurityGroup,
    )
    poller = nmc.network_interfaces.begin_create_or_update(
        rg, name,
        NetworkInterface(
            location=region,
            ip_configurations=[
                NetworkInterfaceIPConfiguration(
                    name="ipcfg",
                    subnet=Subnet(id=subnet_id),
                    public_ip_address=PublicIPAddress(id=public_ip_id),
                    private_ip_allocation_method="Dynamic",
                ),
            ],
            network_security_group=NetworkSecurityGroup(id=nsg_id),
            tags={"managed_by": "matrix"},
        ),
    )
    return poller.result().id


def _create_vm(
    cmc, *,
    rg: str, name: str, region: str, vm_size: str,
    nic_id: str, ssh_pubkey: str, cloud_init_b64: str,
) -> dict:
    """Try Ubuntu 24.04 first, fall back to 22.04 if the image reference
    isn't available in the region/sub. Returns the VM resource dict.

    Uses azure-mgmt-compute's typed models — the track-2 SDK (>=33) no
    longer auto-converts snake_case dicts to the camelCase wire format,
    so a raw dict payload reaches ARM with literal "hardware_profile"
    keys and is rejected with `InvalidRequestContent`. Building the
    models explicitly guarantees correct serialization.
    """
    from azure.mgmt.compute.models import (
        HardwareProfile, ImageReference, LinuxConfiguration, ManagedDiskParameters,
        NetworkInterfaceReference, NetworkProfile, OSDisk, OSProfile,
        SshConfiguration, SshPublicKey, StorageProfile, VirtualMachine,
    )

    def _build(image_ref: dict) -> VirtualMachine:
        return VirtualMachine(
            location=region,
            hardware_profile=HardwareProfile(vm_size=vm_size),
            storage_profile=StorageProfile(
                image_reference=ImageReference(**image_ref),
                os_disk=OSDisk(
                    create_option="FromImage",
                    managed_disk=ManagedDiskParameters(storage_account_type="Standard_LRS"),
                ),
            ),
            os_profile=OSProfile(
                # Linux computer_name limits: ≤64 chars, [a-zA-Z0-9-] only,
                # no underscores. `vm-rnrXXXXXXXX` is 14 chars, all valid.
                # We still sanitize as defence-in-depth in case `name`
                # ever picks up a stray character upstream.
                computer_name="".join(c if c.isalnum() or c == "-" else "-" for c in name)[:64],
                admin_username=_VM_USERNAME,
                linux_configuration=LinuxConfiguration(
                    disable_password_authentication=True,
                    ssh=SshConfiguration(
                        public_keys=[
                            SshPublicKey(
                                path=f"/home/{_VM_USERNAME}/.ssh/authorized_keys",
                                key_data=ssh_pubkey,
                            ),
                        ],
                    ),
                ),
                custom_data=cloud_init_b64,
            ),
            network_profile=NetworkProfile(
                network_interfaces=[NetworkInterfaceReference(id=nic_id, primary=True)],
            ),
            tags={"managed_by": "matrix", "purpose": "self-hosted-runner"},
        )

    try:
        poller = cmc.virtual_machines.begin_create_or_update(rg, name, _build(_UBUNTU_IMAGE))
        return poller.result().as_dict()
    except Exception as e:
        log.warning("runners.vm.image_fallback", error=str(e)[:200])
        poller = cmc.virtual_machines.begin_create_or_update(rg, name, _build(_UBUNTU_IMAGE_FALLBACK))
        return poller.result().as_dict()


# ── Public entry point ──────────────────────────────────────────────────


def provision_runner(runner_id: str) -> None:
    """Background task — drives a registered runner from "provisioning"
    to "online" (or "failed"). Reads the row, looks up its cloud
    connection, fans out the Azure SDK calls, updates the registry's
    ``last_step`` between each so the UI can poll progress."""
    info = registry.get_runner(runner_id)
    if info is None:
        log.error("runners.provision.unknown_runner", runner_id=runner_id)
        return

    def _step(text: str) -> None:
        log.info("runners.provision.step", runner_id=runner_id, step=text)
        registry.update_runner(runner_id, last_step=text)

    def _fail(msg: str) -> None:
        log.error("runners.provision.failed", runner_id=runner_id, error=msg)
        registry.update_runner(runner_id, status="failed", last_step="Failed", error=msg)

    try:
        _step("Looking up cloud connection")
        conn = cc_storage.get_connection("default-tenant", info.cloud_connection_id)
        if conn is None or not isinstance(conn.auth, AzureSpAuth):
            return _fail("Cloud connection not found or not an Azure SP")
        auth: AzureSpAuth = conn.auth

        _step("Authenticating with Azure")
        from azure.mgmt.compute import ComputeManagementClient
        from azure.mgmt.network import NetworkManagementClient
        try:
            from azure.mgmt.resource.resources import ResourceManagementClient
        except ImportError:  # pragma: no cover — pre-v26 SDK
            from azure.mgmt.resource import ResourceManagementClient  # type: ignore[no-redef]

        cred = _credential(auth)
        rmc = ResourceManagementClient(cred, auth.subscription_id)
        nmc = NetworkManagementClient(cred, auth.subscription_id)
        cmc = ComputeManagementClient(cred, auth.subscription_id)

        # Resource group precedence: explicit choice on the runner row →
        # CAF default `rg-matrix-runners-<region>`. The choice is the
        # operator's; we never silently relocate.
        rg = info.resource_group or f"rg-matrix-runners-{info.region}"
        _step(f"Ensuring resource group {rg}")
        _ensure_resource_group(rmc, rg, info.region)

        _step("Ensuring shared VNet")
        subnet_id = _ensure_vnet(nmc, rg=rg, name="matrix-runners-vnet", region=info.region)

        _step("Ensuring NSG (allow SSH)")
        nsg_id = _ensure_nsg(nmc, rg=rg, name="matrix-runners-nsg", region=info.region)

        _step("Allocating public IP")
        pip_name = f"pip-{runner_id}"
        public_ip_id, _early_ip = _create_public_ip(nmc, rg=rg, name=pip_name, region=info.region)

        _step("Creating network interface")
        nic_id = _create_nic(
            nmc, rg=rg, name=f"nic-{runner_id}", region=info.region,
            subnet_id=subnet_id, public_ip_id=public_ip_id, nsg_id=nsg_id,
        )

        _step("Generating SSH key")
        pub, priv = _gen_ssh_keypair()
        registry.update_runner(runner_id, ssh_private_key_pem=priv)

        _step(f"Creating VM ({info.vm_size}, Ubuntu 24.04)")
        vm_name = f"vm-{runner_id}"
        vm_dict = _create_vm(
            cmc, rg=rg, name=vm_name, region=info.region, vm_size=info.vm_size,
            nic_id=nic_id, ssh_pubkey=pub, cloud_init_b64=_cloud_init(runner_id),
        )

        # Re-read the public IP — it has its address now that the VM is up.
        _step("Reading allocated public IP")
        pip_now = nmc.public_ip_addresses.get(rg, pip_name)
        public_ip = pip_now.ip_address

        # cloud-init runs after the VM API call returns — we don't block
        # on its completion (terraform takes ~60s to download). The UI
        # gets to call the runner "online" the moment the VM is ready;
        # the bootstrap log lives on the VM at /var/log/matrix-bootstrap.log.
        _step("VM online (terraform installing via cloud-init in background)")
        time.sleep(2)  # tiny pause so the UI animation looks intentional

        registry.update_runner(
            runner_id,
            status="online",
            last_step="Online",
            public_ip=public_ip,
            resource_group=rg,
            vm_resource_id=vm_dict.get("id"),
        )
        log.info(
            "runners.provision.done",
            runner_id=runner_id,
            public_ip=public_ip,
            vm=vm_dict.get("id"),
        )
    except Exception as e:  # pragma: no cover — surface any SDK error
        _fail(f"{type(e).__name__}: {str(e)[:240]}")

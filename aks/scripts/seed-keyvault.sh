#!/usr/bin/env bash
# Push backend/.env into Azure Key Vault, converting KEY_NAMES (underscores,
# what the app reads) into key-vault-names (dashes, the only thing Key Vault
# accepts). The reverse mapping happens later in the SecretProviderClass, not
# here - this script only needs to get the values into the vault correctly.
#
# Usage (from anywhere, run in WSL bash):
#   bash aks/scripts/seed-keyvault.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$REPO_ROOT/backend/.env"
RESOURCE_GROUP="matrix-infra01"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: $ENV_FILE not found" >&2
  exit 1
fi

# Ask Azure directly - no Terraform dependency. Assumes exactly one vault in
# this resource group (true today: only the akv module creates one).
kv=$(az keyvault list --resource-group "$RESOURCE_GROUP" --query "[0].name" -o tsv)

if [[ -z "$kv" || "$kv" == "None" ]]; then
  echo "ERROR: no Key Vault found in resource group '$RESOURCE_GROUP'." >&2
  echo "Check the name is right:  az keyvault list -o table" >&2
  exit 1
fi

echo "Target vault: $kv"
echo

count=0
while IFS='=' read -r key value; do
  [[ "$key" =~ ^[A-Z_]+$ ]] || continue   # skip comments, blank lines, section headers
  [[ -z "$value" ]] && continue           # skip keys nobody filled in
  kvname=$(echo "$key" | tr '[:upper:]_' '[:lower:]-')
  az keyvault secret set --vault-name "$kv" --name "$kvname" --value "$value" --output none
  echo "  seeded  $kvname"
  count=$((count + 1))
done < "$ENV_FILE"

# The encryption key - NOT read from .env. Generated fresh for this deployment;
# the app's own priority order (MADO_SECRET_KEY env var first) means it never
# touches the local dev .matrix-dev.key file at all once this is set.
fernet=$(openssl rand -base64 32 | tr '+/' '-_')
az keyvault secret set --vault-name "$kv" --name "mado-secret-key" --value "$fernet" --output none
echo "  seeded  mado-secret-key"
count=$((count + 1))

echo
echo "Done - $count secrets pushed to $kv."
echo
echo "Verify:"
echo "  az keyvault secret list --vault-name $kv --query \"[].name\" -o tsv"

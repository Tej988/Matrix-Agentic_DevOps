import type { Cloud } from "../../../components/arch-editor/types";
import {
  cloudCmds, ENVS, HEADER, MANUAL_GATE, rollbackBody,
  type Env,
} from "./shared";

function authStep(cloud: Cloud): string {
  if (cloud === "aws") {
    return [
      "        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'matrix-aws-oidc']]) {",
      "          sh 'aws sts get-caller-identity'",
      "        }",
    ].join("\n");
  }
  return [
    "        withCredentials([azureServicePrincipal('matrix-azure-oidc')]) {",
    "          sh '''",
    "            az login --service-principal -u $AZURE_CLIENT_ID -p $AZURE_CLIENT_SECRET --tenant $AZURE_TENANT_ID",
    "            az account set --subscription $AZURE_SUBSCRIPTION_ID",
    "          '''",
    "        }",
  ].join("\n");
}

function deployStage(env: Env, cloud: Cloud, c = cloudCmds(cloud)): string {
  const manual = MANUAL_GATE[env];
  const inputBlock = manual
    ? [
        "      input {",
        `        message 'Promote to ${env}?'`,
        `        ok 'Approve ${env}'`,
        "        submitter 'release-managers'",
        "      }",
      ].join("\n")
    : "";
  return [
    `    stage('Deploy ${env}') {`,
    `      when { branch 'main' }`,
    inputBlock,
    `      environment {`,
    `        TF_VAR_environment = '${env}'`,
    `      }`,
    `      steps {`,
    authStep(cloud),
    `        sh 'terraform -chdir=infra init -input=false'`,
    `        sh '''`,
    `          set +e`,
    `          terraform -chdir=infra plan -detailed-exitcode -out=tfplan -input=false`,
    `          code=$?`,
    `          set -e`,
    `          if [ $code -eq 1 ]; then echo "[matrix] plan: error"; exit 1; fi`,
    `          if [ $code -eq 2 ]; then echo "[matrix] plan: changes pending"; fi`,
    `        '''`,
    `        script {`,
    `          try {`,
    `            sh 'terraform -chdir=infra apply -input=false -auto-approve tfplan'`,
    `            sh '''`,
    `              ${c.postDeployCmd}`,
    `            '''`,
    `          } catch (err) {`,
    `            echo "[matrix] apply failed - running rollback"`,
    `            sh '''`,
    `              ${rollbackBody(env)}`,
    `            '''`,
    `            error("Deploy ${env} failed")`,
    `          }`,
    `        }`,
    `      }`,
    `    }`,
  ].filter((l) => l !== "").join("\n");
}

export function emitYaml(cloud: Cloud): string {
  const c = cloudCmds(cloud);
  const parts: string[] = [
    HEADER,
    "",
    "pipeline {",
    "  agent any",
    "  options {",
    "    timestamps()",
    "    ansiColor('xterm')",
    "    disableConcurrentBuilds()",
    "  }",
    "  tools {",
    "    terraform 'terraform-1.9.8'",
    "  }",
    "  stages {",
    "    stage('Validate IaC') {",
    "      steps {",
    "        sh 'terraform -chdir=infra fmt -check -recursive'",
    "        sh 'terraform -chdir=infra init -backend=false && terraform -chdir=infra validate'",
    "        sh 'tflint --chdir=infra --recursive'",
    "      }",
    "    }",
    `    stage('Security Scan') {`,
    `      steps {`,
    `        sh '''`,
    `          ${c.securityCmd}`,
    `        '''`,
    `      }`,
    `    }`,
    "    stage('Policy as Code') {",
    "      steps {",
    "        sh 'conftest test --policy policies/opa/ governance/*.tf'",
    "      }",
    "    }",
    "    stage('What-If Plan') {",
    "      steps {",
    authStep(cloud),
    "        sh 'terraform -chdir=infra init -input=false'",
    "        sh '''",
    "          set +e",
    "          terraform -chdir=infra plan -detailed-exitcode -out=tfplan -input=false",
    "          code=$?",
    "          set -e",
    "          if [ $code -eq 1 ]; then echo \"[matrix] plan: error\"; exit 1; fi",
    "          if [ $code -eq 2 ]; then echo \"[matrix] plan: changes pending\"; fi",
    "        '''",
    "        archiveArtifacts artifacts: 'infra/tfplan', fingerprint: true",
    "      }",
    "    }",
  ];
  for (const env of ENVS) {
    parts.push(deployStage(env, cloud, c));
  }
  parts.push("  }", "  post {", "    always { cleanWs() }", "  }", "}");
  return parts.join("\n");
}

import { SEVERITIES, type Severity, type Tool } from "./parse";

const upTo = (failOn: Severity) => SEVERITIES.slice(SEVERITIES.indexOf(failOn)).map((s) => s.toUpperCase());

function step(tool: Tool, failOn: Severity): string {
  switch (tool) {
    case "gitleaks":
      return `      - name: gitleaks (secrets)
        run: docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest detect --source /repo --no-git --redact --exit-code 1`;
    case "trivy":
      return `      - name: trivy (dependencies, secrets, misconfig)
        run: docker run --rm -v "$PWD:/repo" aquasec/trivy:latest fs --exit-code 1 --severity ${upTo(failOn).join(",")} --scanners vuln,secret,misconfig /repo`;
    case "semgrep": {
      const sev =
        failOn === "medium" || failOn === "low" || failOn === "info"
          ? "--severity WARNING --severity ERROR"
          : "--severity ERROR";
      return `      - name: semgrep (static analysis)
        run: docker run --rm -v "$PWD:/src" semgrep/semgrep:latest semgrep scan --config auto --error ${sev} /src`;
    }
    case "mobsfscan":
      return `      - name: mobsfscan (mobile)
        run: |
          pipx install mobsfscan
          mobsfscan .`;
  }
}

/** GitHub Actions workflow with only the chosen tools. Pin image tags to versions you trust before relying on it. */
export function renderCiWorkflow(tools: readonly Tool[], failOn: Severity): string {
  return `name: security
on:
  pull_request:
permissions:
  contents: read
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
${tools.map((t) => step(t, failOn)).join("\n")}
`;
}

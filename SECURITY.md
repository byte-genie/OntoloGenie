<!--
SPDX-FileCopyrightText: Copyright 2026 ByteGenie
SPDX-License-Identifier: Apache-2.0
-->

# Security Policy

ByteGenie takes the security of **OntoloGenie** and your connected data warehouses seriously.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Report suspected vulnerabilities privately through either channel:

1. **GitHub Private Vulnerability Reporting (Preferred):**  
   Open a private advisory at [github.com/byte-genie/OntoloGenie/security/advisories/new](https://github.com/byte-genie/OntoloGenie/security/advisories/new).
2. **Email:**  
   Send details to **info@byte-genie.com** with the subject line `[Security] OntoloGenie`.

Please include:
- Affected component (`ontologenie-web`, `ontologenie-server`, `ingestion-service`, `mcp`, or a specific connector) and version/commit SHA.
- Clear steps or proof-of-concept to reproduce the issue.
- Assessment of potential impact (authentication/RBAC bypass, SQL injection, SSRF, credential exposure, etc.).

We review all reports promptly and coordinate disclosure once a fix is available.

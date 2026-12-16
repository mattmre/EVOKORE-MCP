# Third-party licenses

This curated 60-skill distribution includes orchestration guidance adapted from [AGENT-33](https://github.com/mattmre/AGENT33-PUBLIC) under the [Apache License 2.0](LICENSE-AGENT33.txt), plus curated skills and adaptations from the openly-licensed upstream repositories below. See [NOTICE](NOTICE) for retained copyright notices and license terms.

## Included Upstreams (Curated Skills)

### anthropics/skills (Apache-2.0 cohort)
- **Source:** <https://github.com/anthropics/skills>
- **Included skills:** `mcp-builder` (pinned `ca45fc496a3436251f191354091d557da31c15b5`, 2026-10-28, MCP TS SDK v2), `skill-creator`, `webapp-testing`
- **License:** Apache License, Version 2.0 — each skill's `LICENSE.txt` is the authoritative copy for that skill.
- **Copyright:** Copyright (c) Anthropic, PBC.

### OthmanAdi/planning-with-files
- **Source:** <https://github.com/OthmanAdi/planning-with-files>
- **Included skill:** `planning-with-files` (`v3.33.0`, pinned `15109ceb006076635ef57e136848e822b07661b7`, 2026-12-15)
- **License:** MIT License
- **Copyright:** Copyright (c) 2026 Ahmad Adi

### mattpocock/skills
- **Source:** <https://github.com/mattpocock/skills>
- **Adapted skills:** `improve-codebase-architecture`, `zoom-out`, `to-issues`, `to-prd`, `github-triage`, `triage-bug`, plus TDD/handoff/review refinements in `orch-tdd`, `orch-handoff`, and `orch-review`
- **Pinned baseline / refresh commits:** `90ea8eec03d4ae8f43427aaf6fe4722653561a42` and `4cf254eb8ad1036500595515332f8b3030c25cce` (2026-12-15)
- **License:** MIT License
- **Copyright:** Copyright (c) 2026 Matt Pocock

### wshobson/agents (WSHOBSON PLUGINS — curated 3-skill subset)
- **Source:** <https://github.com/wshobson/agents>
- **Included skills:** `parallel-debugging` (`a5ab5d8f`), `architecture-decision-records` (`0874a27b17a22e2b7c2e2bcd725768e0803cad06`, 2026-10-17), `postmortem-writing` (`3276341fdc23d1a322d099e20177d70df6b2caa4`, 2026-12-08)
- **License:** MIT License (see `SKILLS/WSHOBSON PLUGINS/LICENSE`)
- **Copyright:** Copyright (c) 2024 Seth Hobson

---

## Historical Trait Provenance Sources (Excluded from Skill Pack)

The following sources are recorded for historical provenance of the trait catalog; their full libraries are excluded from this release:

- **anthropics/anthropic-cookbook** (`88a73996fdc2cf4552c4f2f0fc2b1d90bc885cab`, MIT, Copyright (c) 2023 Anthropic)
- **K-Dense-AI/claude-skills-mcp** (`6238e705f9591b220d84661df4739707a7d7eb21`, MIT, Copyright (c) 2025 K-Dense Inc.)
- **modelcontextprotocol/servers** (`0e0697902816a7bcc92a5577cedae3d1f5302f01`, Apache-2.0 / MIT / CC BY 4.0)
- **aden-hive/hive** (`b993d886`, Apache-2.0, Copyright 2024 Aden)

---

## Full MIT License text

```
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## EVOKORE-MCP's own code

This repository's own original code, documentation, and configuration are licensed under the MIT License — see [`LICENSE`](LICENSE) for the authoritative text and [`NOTICE`](NOTICE) for the high-level attribution summary.

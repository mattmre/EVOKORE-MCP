import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillManager, isPlaceholderSkillName } from '../../src/SkillManager';

const expectedNames = [
  "aep-framework",
  "agent-archetypes",
  "agent-spawn",
  "agent-supply-chain-audit",
  "agentic-jujutsu",
  "anti-slop",
  "arch-aep-runner",
  "architecture-decision-records",
  "brutal-honesty-validation",
  "compound-lesson-capture",
  "cross-model-software-factory",
  "docs-architect",
  "github-triage",
  "handoff-protocol",
  "implementation-session",
  "improve-codebase-architecture",
  "improvement-cycles",
  "interactive-mockup-studio",
  "master-workflow-555",
  "mcp-builder",
  "merge-campaign",
  "orch-build-fix",
  "orch-docs",
  "orch-e2e",
  "orch-handoff",
  "orch-panel",
  "orch-plan",
  "orch-refactor",
  "orch-research",
  "orch-review",
  "orch-status",
  "orch-tasks",
  "orch-tdd",
  "orch-verify",
  "orchestration-commands",
  "orchestration-framework",
  "orchestration-schemas",
  "panel-of-experts",
  "parallel-debugging",
  "planning-with-files",
  "policy-pack-v1",
  "postmortem-writing",
  "pr-manager",
  "pr-merge-factory",
  "repo-ingestor",
  "repo-sprawl-merge-cleanup",
  "security-review",
  "session-wrap",
  "skill-audit-cleaner",
  "skill-creator",
  "sparc-methodology",
  "to-issues",
  "to-prd",
  "tool-governance",
  "triage-bug",
  "verification-quality",
  "webapp-testing",
  "workflow-run",
  "workflow-templates",
  "zoom-out"
];

const scratch: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function index(root: string) {
  vi.stubEnv('EVOKORE_SKILLS_DIR', root);
  vi.stubEnv('EVOKORE_SKILL_HOST_MODE', 'all');
  vi.stubEnv('EVOKORE_HOME', path.join(os.homedir(), '.evokore'));
  const manager = new SkillManager({ callProxiedTool: vi.fn() } as any);
  await manager.loadSkills(true);
  return manager;
}

it('indexes all 60 curated skills and serves their real instructions', async () => {
  const manager = await index(path.resolve(__dirname, '../../SKILLS'));
  expect(manager.getSkillCount()).toBe(expectedNames.length);
  for (const name of [
    'master-workflow-555',
    'cross-model-software-factory',
    'interactive-mockup-studio',
    'repo-sprawl-merge-cleanup',
    'merge-campaign',
    'skill-audit-cleaner',
    'compound-lesson-capture',
    'agent-supply-chain-audit',
    'mcp-builder',
    'planning-with-files',
    'panel-of-experts',
    'orch-review',
  ]) {
    const match = manager.searchSkills(name, 10).find(m => m.skill.name === name);
    expect(match?.skill.filePath.split(path.sep).pop(), name).toBe('SKILL.md');
  }
  const help = await manager.handleToolCall('get_skill_help', { skill_name: 'cross-model-software-factory' });
  expect(help.content[0].text).toContain('### Skill Overview: cross-model-software-factory');
  expect(help.content[0].text).toContain('Cross-Model Software Factory');
  const panelHelp = await manager.handleToolCall('get_skill_help', { skill_name: 'panel-of-experts' });
  expect(panelHelp.content[0].text).toContain('# Panel review');
  const workflow = await manager.handleToolCall('resolve_workflow', { objective: 'orch-review' });
  expect(workflow.content[0].text).toContain('<activated_skill name="orch-review"');
});

it('rejects templates, loose references and case variants during directory traversal', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evokore-index-'));
  scratch.push(root);
  for (const name of ['your-skill-name', '{{title}}', '<name>', 'TODO', '']) {
    expect(isPlaceholderSkillName(name)).toBe(true);
  }
  expect(isPlaceholderSkillName('real-review')).toBe(false);
  expect(isPlaceholderSkillName('my-skill')).toBe(false);
  for (const [name, file] of [['real-review', 'SKILL.md'], ['template-skill', 'SKILL.md'],
    ['panel-notes', 'panel.md'], ['wrong-case', 'skill.md'], ['guide', 'README.md']]) {
    const dir = path.join(root, 'Examples', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), `---\nname: ${name}\ndescription: Review project documentation.\n---\n# Review\n`);
  }
  const manager = await index(root);
  expect(manager.getSkillCount()).toBe(1);
  expect(manager.searchSkills('real-review', 1)[0].skill.name).toBe('real-review');
});

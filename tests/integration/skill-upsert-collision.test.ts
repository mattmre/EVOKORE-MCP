/**
 * upsertSkill shallow-wins + same-depth lexicographic filePath tie.
 */
import { describe, it, expect, afterEach } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { SkillManager } from "../../src/SkillManager.ts";

function writeSkill(dir: string, name: string, marker: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    `---
name: ${name}
description: Use when testing upsertSkill collision policy for EVOKORE skill indexing.
---

MARKER ${marker}
`
  );
}

describe("SkillManager upsertSkill collision", () => {
  const homes: string[] = [];
  const prevSkillsDir = process.env.EVOKORE_SKILLS_DIR;
  const prevHost = process.env.EVOKORE_SKILL_HOST_MODE;

  afterEach(() => {
    if (prevSkillsDir === undefined) delete process.env.EVOKORE_SKILLS_DIR;
    else process.env.EVOKORE_SKILLS_DIR = prevSkillsDir;
    if (prevHost === undefined) delete process.env.EVOKORE_SKILL_HOST_MODE;
    else process.env.EVOKORE_SKILL_HOST_MODE = prevHost;
    for (const dir of homes.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("same name at depth 0 wins over nested duplicate", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skill-upsert-"));
    homes.push(tmp);
    const skills = path.join(tmp, "SKILLS");
    const cat = path.join(skills, "DupCat");
    writeSkill(path.join(cat, "same-name"), "same-name", "SHALLOW");
    writeSkill(path.join(cat, "deep", "nested", "same-name"), "same-name", "DEEP");
    process.env.EVOKORE_SKILLS_DIR = skills;
    process.env.EVOKORE_SKILL_HOST_MODE = "all";

    const sm = new SkillManager({ callProxiedTool: async () => ({ content: [] }) } as any);
    await sm.loadSkills();
    const cache = (sm as any).skillsCache as Map<string, { content: string; pathDepth: number; filePath: string }>;
    const key = "dupcat/same-name";
    expect(cache.has(key)).toBe(true);
    expect(cache.get(key)!.pathDepth).toBe(0);
    expect(cache.get(key)!.content).toContain("MARKER SHALLOW");
    expect(cache.get(key)!.filePath).toContain(`${path.sep}same-name${path.sep}SKILL.md`);
    expect(cache.get(key)!.filePath).not.toContain(`${path.sep}nested${path.sep}`);
  });

  it("same-depth collision keeps lexicographically smaller filePath", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skill-upsert-tie-"));
    homes.push(tmp);
    const skills = path.join(tmp, "SKILLS");
    const cat = path.join(skills, "DupCat");
    writeSkill(path.join(cat, "zzz", "tie-name"), "tie-name", "ZZZ");
    writeSkill(path.join(cat, "aaa", "tie-name"), "tie-name", "AAA");
    process.env.EVOKORE_SKILLS_DIR = skills;
    process.env.EVOKORE_SKILL_HOST_MODE = "all";

    const sm = new SkillManager({ callProxiedTool: async () => ({ content: [] }) } as any);
    await sm.loadSkills();
    const cache = (sm as any).skillsCache as Map<string, { content: string; pathDepth: number; filePath: string }>;
    const key = "dupcat/tie-name";
    expect(cache.has(key)).toBe(true);
    expect(cache.get(key)!.pathDepth).toBe(1);
    expect(cache.get(key)!.content).toContain("MARKER AAA");
    expect(cache.get(key)!.filePath).toContain(`${path.sep}aaa${path.sep}`);
  });
});

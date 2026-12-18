#!/usr/bin/env node
/**
 * Universal Multi-Harness Installer for WPReplica (wpreplica-install).
 *
 * Installs WPReplica's agents, skills, rules, and CLI toolkit cleanly using
 * each AI harness's native directory conventions:
 *   --target universal    (AGENTS.md + .agents/skills + .agents/agents)
 *   --target claude       (Claude Code: .claude/agents + .claude/skills + CLAUDE.md, workspace or --global)
 *   --target cursor       (Cursor: .cursor/rules/wpreplica.mdc + .cursor/agents + .agents/skills)
 *   --target codex        (OpenAI Codex: AGENTS.md + .agents/skills + .agents/agents)
 *   --target gemini       (Gemini CLI: .gemini/agents + .gemini/skills + GEMINI.md)
 *   --target windsurf     (Windsurf: .windsurf/rules/wpreplica.md [always_on] + .agents/skills + .agents/agents)
 *   --target copilot      (GitHub Copilot: .github/copilot-instructions.md + .agents/skills + .agents/agents)
 *   --target antigravity  (Antigravity Plugin: ~/.gemini/config/plugins/wpreplica [--global] or .agents/plugins/wpreplica)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntrypoint, requireFlagValue } from './lib/cli-utils.mjs';

export const SUPPORTED_TARGETS = new Set([
  'universal',
  'claude',
  'cursor',
  'codex',
  'gemini',
  'windsurf',
  'copilot',
  'antigravity'
]);

const GLOBAL_SUPPORTED_TARGETS = new Set(['antigravity', 'claude']);

const FULL_BUNDLE_ITEMS = [
  'AGENTS.md',
  'plugin.json',
  '.claude-plugin',
  'gemini-extension.json',
  'package.json',
  'package-lock.json',
  'README.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'SECURITY.md',
  'assets',
  'rules',
  'agents',
  'skills',
  'scripts'
];

export function normalizeTarget(raw) {
  const val = String(raw || 'universal').trim().toLowerCase();
  const aliases = {
    'claude-code': 'claude',
    'gemini-cli': 'gemini',
    'github-copilot': 'copilot',
    'openai-codex': 'codex'
  };
  const resolved = aliases[val] || val;
  if (!SUPPORTED_TARGETS.has(resolved)) {
    throw new Error(`Unsupported target "${raw}". Choose one of: ${[...SUPPORTED_TARGETS].join(', ')}`);
  }
  return resolved;
}

export function resolveInstallPlan({ target = 'universal', scope = 'workspace', workspace = null, repoRoot }) {
  const normalizedTarget = normalizeTarget(target);
  const absRepo = path.resolve(repoRoot);
  const absWorkspace = workspace ? path.resolve(workspace) : process.cwd();

  if (scope === 'global' && !GLOBAL_SUPPORTED_TARGETS.has(normalizedTarget)) {
    throw new Error(
      `--global is only supported for targets: ${[...GLOBAL_SUPPORTED_TARGETS].join(', ')}. ` +
      `For --target ${normalizedTarget}, pass --workspace /path/to/your-project.`
    );
  }

  if (normalizedTarget === 'antigravity') {
    const destDir = scope === 'global'
      ? path.join(os.homedir(), '.gemini', 'config', 'plugins', 'wpreplica')
      : path.join(absWorkspace, '.agents', 'plugins', 'wpreplica');
    return { target: normalizedTarget, scope, destDir, mode: 'full-plugin', absRepo, absWorkspace };
  }

  if (normalizedTarget === 'claude' && scope === 'global') {
    const destDir = path.join(os.homedir(), '.claude');
    return { target: normalizedTarget, scope, destDir, mode: 'claude-dirs', absRepo, absWorkspace };
  }

  return {
    target: normalizedTarget,
    scope: 'workspace',
    destDir: absWorkspace,
    mode: `workspace-${normalizedTarget}`,
    absRepo,
    absWorkspace
  };
}

function isSameOrInside(parentDir, candidateDir) {
  const realParent = fs.existsSync(parentDir) ? fs.realpathSync(path.resolve(parentDir)) : path.resolve(parentDir);
  const realCandidate = fs.existsSync(candidateDir) ? fs.realpathSync(path.resolve(candidateDir)) : path.resolve(candidateDir);
  const a = process.platform === 'win32' ? realParent.toLowerCase() : realParent;
  const b = process.platform === 'win32' ? realCandidate.toLowerCase() : realCandidate;
  if (a === b) return true;
  const rel = path.relative(a, b);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Inserts OR cleanly updates a `<!-- wpreplica:start --> ... <!-- wpreplica:end -->`
 * block in-place while preserving all user-authored text outside the markers.
 */
export function upsertDelimitedBlock(filePath, content) {
  const startMarker = '<!-- wpreplica:start -->';
  const endMarker = '<!-- wpreplica:end -->';
  const wrapped = `${startMarker}\n${content.trim()}\n${endMarker}`;

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';

  const startIdx = existing.indexOf(startMarker);
  const endIdx = existing.indexOf(endMarker);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx);
    const after = existing.slice(endIdx + endMarker.length);
    const next = `${before}${wrapped}${after}`;
    fs.writeFileSync(filePath, next.endsWith('\n') ? next : `${next}\n`, 'utf8');
    return 'updated';
  }

  const sep = existing.length > 0 && !existing.endsWith('\n\n') ? (existing.endsWith('\n') ? '\n' : '\n\n') : '';
  fs.writeFileSync(filePath, `${existing}${sep}${wrapped}\n`, 'utf8');
  return 'inserted';
}

function copyCleanDir(src, dst) {
  if (fs.existsSync(dst)) {
    fs.rmSync(dst, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, force: true });
}

function copyAgentsForHarness(absRepo, agentsDest, target) {
  fs.mkdirSync(agentsDest, { recursive: true });
  for (const file of fs.readdirSync(path.join(absRepo, 'agents'))) {
    let text = fs.readFileSync(path.join(absRepo, 'agents', file), 'utf8');
    // For Claude Code, add native `disallowedTools: Edit` on Judge to prevent source patching
    if (target === 'claude' && file === 'wpreplica-judge.md' && !text.includes('disallowedTools:')) {
      text = text.replace(/^(---\r?\n[\s\S]*?)(---)/, '$1disallowedTools: Edit\n$2');
    }
    fs.writeFileSync(path.join(agentsDest, file), text, 'utf8');
  }
}

export function executeInstallPlan(plan, { dryRun = false } = {}) {
  const { absRepo, destDir, target, mode } = plan;

  if (isSameOrInside(absRepo, destDir)) {
    throw new Error(
      `Refusing to install WPReplica inside its own source repository (${destDir}). ` +
      'Pass --workspace /path/to/your-project or --global.'
    );
  }

  const actions = [];

  if (mode === 'full-plugin') {
    actions.push(`Copy full plugin bundle -> ${destDir}`);
    if (!dryRun) {
      fs.mkdirSync(destDir, { recursive: true });
      for (const item of FULL_BUNDLE_ITEMS) {
        const src = path.join(absRepo, item);
        if (!fs.existsSync(src)) continue;
        const dst = path.join(destDir, item);
        if (fs.statSync(src).isDirectory()) {
          copyCleanDir(src, dst);
        } else {
          fs.copyFileSync(src, dst);
        }
      }
    }
    return { plan, actions };
  }

  const rulesText = fs.readFileSync(path.join(absRepo, 'AGENTS.md'), 'utf8');

  if (target === 'claude') {
    const base = plan.scope === 'global' ? destDir : path.join(destDir, '.claude');
    const claudeMdPath = plan.scope === 'global' ? path.join(destDir, 'CLAUDE.md') : path.join(destDir, 'CLAUDE.md');
    actions.push(`Install agents -> ${path.join(base, 'agents')}`);
    actions.push(`Install skills -> ${path.join(base, 'skills')}`);
    actions.push(`Upsert guardrails -> ${claudeMdPath}`);
    if (!dryRun) {
      copyAgentsForHarness(absRepo, path.join(base, 'agents'), 'claude');
      fs.mkdirSync(path.join(base, 'skills'), { recursive: true });
      for (const d of fs.readdirSync(path.join(absRepo, 'skills'))) {
        copyCleanDir(path.join(absRepo, 'skills', d), path.join(base, 'skills', d));
      }
      upsertDelimitedBlock(claudeMdPath, rulesText);
    }
    return { plan, actions };
  }

  // Native per-harness skills & agents destinations
  const skillsDest = target === 'gemini'
    ? path.join(destDir, '.gemini', 'skills')
    : path.join(destDir, '.agents', 'skills');

  const agentsDest = target === 'gemini'
    ? path.join(destDir, '.gemini', 'agents')
    : (target === 'cursor'
      ? path.join(destDir, '.cursor', 'agents')
      : path.join(destDir, '.agents', 'agents'));

  actions.push(`Install skills -> ${skillsDest}`);
  actions.push(`Install agents -> ${agentsDest}`);

  if (!dryRun) {
    fs.mkdirSync(skillsDest, { recursive: true });
    for (const d of fs.readdirSync(path.join(absRepo, 'skills'))) {
      copyCleanDir(path.join(absRepo, 'skills', d), path.join(skillsDest, d));
    }
    copyAgentsForHarness(absRepo, agentsDest, target);
  }

  if (target === 'cursor') {
    const ruleFile = path.join(destDir, '.cursor', 'rules', 'wpreplica.mdc');
    actions.push(`Write Cursor rule -> ${ruleFile}`);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(ruleFile), { recursive: true });
      const mdc = `---\ndescription: WPReplica WordPress-to-Code multi-agent cloning guardrails\nalwaysApply: true\n---\n\n${rulesText}`;
      fs.writeFileSync(ruleFile, mdc, 'utf8');
    }
  } else if (target === 'windsurf') {
    const ruleFile = path.join(destDir, '.windsurf', 'rules', 'wpreplica.md');
    actions.push(`Write Windsurf always_on rule -> ${ruleFile}`);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(ruleFile), { recursive: true });
      const md = `---\ntrigger: always_on\n---\n\n${rulesText}`;
      fs.writeFileSync(ruleFile, md, 'utf8');
    }
  } else if (target === 'copilot') {
    const copilotFile = path.join(destDir, '.github', 'copilot-instructions.md');
    actions.push(`Upsert Copilot instructions -> ${copilotFile}`);
    if (!dryRun) {
      upsertDelimitedBlock(copilotFile, rulesText);
    }
  } else if (target === 'gemini') {
    const geminiMd = path.join(destDir, 'GEMINI.md');
    actions.push(`Upsert GEMINI.md instructions -> ${geminiMd}`);
    if (!dryRun) {
      upsertDelimitedBlock(geminiMd, rulesText);
    }
  } else {
    const agentsMd = path.join(destDir, 'AGENTS.md');
    actions.push(`Upsert AGENTS.md instructions -> ${agentsMd}`);
    if (!dryRun) {
      upsertDelimitedBlock(agentsMd, rulesText);
    }
  }

  return { plan, actions };
}

export function parseInstallArgs(argv) {
  const args = { target: 'universal', scope: 'workspace', workspace: null, dryRun: false, help: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--target' || a === '-t') { args.target = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--workspace' || a === '-w') {
      args.scope = 'workspace';
      args.workspace = requireFlagValue(argv, i, a);
      i += 1;
    } else if (a === '--global' || a === '-g') {
      args.scope = 'global';
    } else if (a === '--dry-run') {
      args.dryRun = true;
    } else if (a === '--help' || a === '-h') {
      args.help = true;
    } else {
      throw new Error(`Unknown flag: ${a}`);
    }
  }
  return args;
}

function main() {
  const args = parseInstallArgs(process.argv);
  if (args.help) {
    console.log([
      'WPReplica Universal Multi-Agent Installer (wpreplica-install)',
      '',
      'Usage:',
      '  wpreplica-install --target <universal|claude|cursor|codex|gemini|windsurf|copilot|antigravity> [--workspace <dir> | --global] [--dry-run]',
      '',
      'Note: --global is supported for `claude` and `antigravity`; all other targets install into --workspace <dir>.'
    ].join('\n'));
    process.exit(0);
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const plan = resolveInstallPlan({ ...args, repoRoot });
  const { actions } = executeInstallPlan(plan, { dryRun: args.dryRun });

  const prefix = args.dryRun ? '[dry-run] ' : '';
  console.log(`${prefix}WPReplica install (${plan.target} / ${plan.scope}):`);
  for (const act of actions) console.log(`  - ${act}`);
  console.log('\nTo make the CLI binaries (`wpreplica-ftp`, `wpreplica-sql`, `wpreplica-judge`, `wpreplica-state`, etc.) available in every workspace:');
  console.log(`  cd "${repoRoot}" && npm install && npm link`);
}

if (isMainEntrypoint(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

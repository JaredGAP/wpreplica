#!/usr/bin/env node
/**
 * Universal Multi-Harness Installer for WPReplica (wpreplica-install).
 *
 * Installs WPReplica's agents, skills, rules, and CLI toolkit cleanly for ANY
 * AI coding agent harness:
 *   --target universal    (default: AGENTS.md + .agents/skills + .agents/agents)
 *   --target claude       (Claude Code: .claude/agents + .claude/skills + CLAUDE.md pointer)
 *   --target cursor       (Cursor: .cursor/rules/wpreplica.mdc + .agents/skills + .agents/agents)
 *   --target codex        (OpenAI Codex: AGENTS.md + .agents/skills + .agents/agents)
 *   --target gemini       (Gemini CLI: .gemini/skills + GEMINI.md pointer)
 *   --target windsurf     (Windsurf: .windsurf/rules/wpreplica.md + .agents/skills)
 *   --target copilot      (GitHub Copilot: .github/copilot-instructions.md + .agents/skills)
 *   --target antigravity  (Antigravity Plugin: ~/.gemini/config/plugins/wpreplica or .agents/plugins/wpreplica)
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

const FULL_BUNDLE_ITEMS = [
  'AGENTS.md',
  'plugin.json',
  '.claude-plugin',
  'gemini-extension.json',
  'package.json',
  'package-lock.json',
  'README.md',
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

function appendOrCreatePointer(filePath, marker, block) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  if (existing.includes(marker)) return false;
  const sep = existing.length > 0 && !existing.endsWith('\n\n') ? '\n\n' : '';
  fs.writeFileSync(filePath, `${existing}${sep}${block}\n`, 'utf8');
  return true;
}

function copyCleanDir(src, dst) {
  if (fs.existsSync(dst)) {
    fs.rmSync(dst, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, force: true });
}

export function executeInstallPlan(plan, { dryRun = false } = {}) {
  const { absRepo, destDir, target, mode } = plan;

  if (path.resolve(absRepo) === path.resolve(destDir)) {
    throw new Error(`Refusing to install WPReplica onto its own source repository (${destDir}). Pass --workspace /path/to/your-project or --global.`);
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
    actions.push(`Install agents -> ${path.join(base, 'agents')}`);
    actions.push(`Install skills -> ${path.join(base, 'skills')}`);
    if (!dryRun) {
      fs.mkdirSync(path.join(base, 'agents'), { recursive: true });
      fs.mkdirSync(path.join(base, 'skills'), { recursive: true });
      for (const f of fs.readdirSync(path.join(absRepo, 'agents'))) {
        fs.copyFileSync(path.join(absRepo, 'agents', f), path.join(base, 'agents', f));
      }
      for (const d of fs.readdirSync(path.join(absRepo, 'skills'))) {
        copyCleanDir(path.join(absRepo, 'skills', d), path.join(base, 'skills', d));
      }
      if (plan.scope === 'workspace') {
        appendOrCreatePointer(
          path.join(destDir, 'CLAUDE.md'),
          '<!-- wpreplica:start -->',
          `<!-- wpreplica:start -->\n${rulesText.trim()}\n<!-- wpreplica:end -->`
        );
      }
    }
    return { plan, actions };
  }

  // Shared workspace skills & agents install for universal/cursor/codex/gemini/windsurf/copilot
  const skillsDest = target === 'gemini'
    ? path.join(destDir, '.gemini', 'skills')
    : path.join(destDir, '.agents', 'skills');
  const agentsDest = path.join(destDir, '.agents', 'agents');

  actions.push(`Install skills -> ${skillsDest}`);
  actions.push(`Install agents -> ${agentsDest}`);

  if (!dryRun) {
    fs.mkdirSync(skillsDest, { recursive: true });
    fs.mkdirSync(agentsDest, { recursive: true });
    for (const d of fs.readdirSync(path.join(absRepo, 'skills'))) {
      copyCleanDir(path.join(absRepo, 'skills', d), path.join(skillsDest, d));
    }
    for (const f of fs.readdirSync(path.join(absRepo, 'agents'))) {
      fs.copyFileSync(path.join(absRepo, 'agents', f), path.join(agentsDest, f));
    }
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
    actions.push(`Write Windsurf rule -> ${ruleFile}`);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(ruleFile), { recursive: true });
      fs.writeFileSync(ruleFile, rulesText, 'utf8');
    }
  } else if (target === 'copilot') {
    const copilotFile = path.join(destDir, '.github', 'copilot-instructions.md');
    actions.push(`Append Copilot instructions -> ${copilotFile}`);
    if (!dryRun) {
      appendOrCreatePointer(
        copilotFile,
        '<!-- wpreplica:start -->',
        `<!-- wpreplica:start -->\n${rulesText.trim()}\n<!-- wpreplica:end -->`
      );
    }
  } else if (target === 'gemini') {
    const geminiMd = path.join(destDir, 'GEMINI.md');
    actions.push(`Append GEMINI.md instructions -> ${geminiMd}`);
    if (!dryRun) {
      appendOrCreatePointer(
        geminiMd,
        '<!-- wpreplica:start -->',
        `<!-- wpreplica:start -->\n${rulesText.trim()}\n<!-- wpreplica:end -->`
      );
    }
  } else {
    // universal / codex -> root AGENTS.md
    const agentsMd = path.join(destDir, 'AGENTS.md');
    actions.push(`Append AGENTS.md instructions -> ${agentsMd}`);
    if (!dryRun) {
      appendOrCreatePointer(
        agentsMd,
        '<!-- wpreplica:start -->',
        `<!-- wpreplica:start -->\n${rulesText.trim()}\n<!-- wpreplica:end -->`
      );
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
      'Examples:',
      '  node scripts/install-plugin.mjs --target universal --workspace /path/to/my-app',
      '  node scripts/install-plugin.mjs --target claude --workspace /path/to/my-app',
      '  node scripts/install-plugin.mjs --target cursor --workspace /path/to/my-app',
      '  node scripts/install-plugin.mjs --target antigravity --global'
    ].join('\n'));
    process.exit(0);
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const plan = resolveInstallPlan({ ...args, repoRoot });
  const { actions } = executeInstallPlan(plan, { dryRun: args.dryRun });

  const prefix = args.dryRun ? '[dry-run] ' : '';
  console.log(`${prefix}WPReplica install (${plan.target} / ${plan.scope}):`);
  for (const act of actions) console.log(`  - ${act}`);
  console.log('\nTo make the CLI binaries (`wpreplica-ftp`, `wpreplica-sql`, `wpreplica-judge`, etc.) available in every workspace:');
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

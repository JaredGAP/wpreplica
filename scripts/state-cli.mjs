#!/usr/bin/env node
/**
 * CLI wrapper for `.wpreplica/state.json` so any AI agent harness
 * (Claude Code, Cursor, Codex, Gemini CLI, Windsurf, Copilot, Antigravity)
 * can manage phases, batches, approvals, and Judge gates atomically.
 */

import path from 'node:path';
import { isMainEntrypoint, requireFlagValue } from './lib/cli-utils.mjs';
import {
  createInitialState,
  loadState,
  saveState,
  startPhase,
  registerPhaseBatches,
  updateBatchVerdict,
  recordJudgeVerdict,
  completePhase
} from './lib/state-store.mjs';

function parseArgs(argv) {
  const command = argv[2];
  const args = { command, statePath: '.wpreplica/state.json', resetAfterUserResolution: false };
  for (let i = 3; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--state') { args.statePath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--project') { args.projectId = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--live-url') { args.liveUrl = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--phase') { args.phase = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--verdict') { args.verdict = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--report') { args.reportPath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--batch') { args.batchId = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--batches-json') { args.batchesJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--reset-escalation') { args.resetAfterUserResolution = true; }
    else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv);
  if (!args.command || args.help || args.command === '--help') {
    console.log([
      'WPReplica State Machine CLI (wpreplica-state)',
      '',
      'Commands:',
      '  init           --project <id> --live-url <url> [--state .wpreplica/state.json]',
      '  status         [--state .wpreplica/state.json]',
      '  approve-plan   [--state .wpreplica/state.json]',
      '  start-phase    --phase <0-9> [--state .wpreplica/state.json]',
      '  set-batches    --phase <0-9> --batches-json \'[{"id":"batch-1","routes":["/"]}]\'',
      '  record-verdict --phase <4-9> --verdict <PASS|FAIL> --report <path> [--batch <id>] [--reset-escalation]',
      '  complete-phase --phase <0-9> [--state .wpreplica/state.json]'
    ].join('\n'));
    process.exit(0);
  }

  const statePath = path.resolve(args.statePath);
  const workspaceRoot = path.resolve(path.dirname(statePath), '..');

  if (args.command === 'init') {
    const state = createInitialState({ projectId: args.projectId, liveUrl: args.liveUrl });
    const saved = saveState(statePath, state);
    console.log(JSON.stringify({ initialized: statePath, projectId: saved.projectId, currentPhase: saved.currentPhase }, null, 2));
    return;
  }

  const state = loadState(statePath);
  if (!state) {
    throw new Error(`State file not found: ${statePath}. Run "wpreplica-state init" first.`);
  }

  if (args.command === 'status') {
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  if (args.command === 'approve-plan') {
    state.planApproved = true;
    saveState(statePath, state);
    console.log(JSON.stringify({ planApproved: true, statePath }, null, 2));
    return;
  }

  if (args.command === 'start-phase') {
    startPhase(state, args.phase);
    saveState(statePath, state);
    console.log(JSON.stringify({ currentPhase: state.currentPhase, status: state.phases[String(state.currentPhase)].status }, null, 2));
    return;
  }

  if (args.command === 'set-batches') {
    const batches = JSON.parse(args.batchesJson || '[]');
    registerPhaseBatches(state, args.phase, batches);
    saveState(statePath, state);
    console.log(JSON.stringify({ phase: Number(args.phase), batchesCount: batches.length }, null, 2));
    return;
  }

  if (args.command === 'record-verdict') {
    if (args.batchId) {
      updateBatchVerdict(state, args.phase, args.batchId, { verdict: args.verdict, reportPath: args.reportPath });
    } else {
      recordJudgeVerdict(state, args.phase, {
        verdict: args.verdict,
        reportPath: args.reportPath,
        resetAfterUserResolution: args.resetAfterUserResolution
      });
    }
    saveState(statePath, state);
    console.log(JSON.stringify({ phase: Number(args.phase), batch: args.batchId || null, verdict: args.verdict, stateStatus: state.status }, null, 2));
    return;
  }

  if (args.command === 'complete-phase') {
    completePhase(state, args.phase, { workspaceRoot });
    saveState(statePath, state);
    console.log(JSON.stringify({ phase: Number(args.phase), status: 'done', overallStatus: state.status }, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${args.command}`);
}

if (isMainEntrypoint(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

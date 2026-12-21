#!/usr/bin/env node
/**
 * CLI wrapper for `.wpreplica/state.json` (wpreplica-state) so any AI coding
 * harness can manage phases, batches, metadata, approvals, and Judge gates atomically.
 */

import fs from 'node:fs';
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
  recordPhaseEvidence,
  aggregatePhaseBatches,
  completePhase
} from './lib/state-store.mjs';

function parseArgs(argv) {
  const command = argv[2];
  const args = {
    command,
    statePath: '.wpreplica/state.json',
    workspace: null,
    resetAfterUserResolution: false,
    force: false
  };
  for (let i = 3; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--state') { args.statePath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--workspace') { args.workspace = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--project') { args.projectId = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--live-url') { args.liveUrl = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--phase') { args.phase = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--verdict') { args.verdict = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--report') { args.reportPath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--out') { args.out = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--batch') { args.batchId = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--batches-json') { args.batchesJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--capabilities-json') { args.capabilitiesJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--decisions-json') { args.decisionsJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--label') { args.label = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--note') { args.note = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--metrics-json') { args.metricsJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--override-reason') { args.overrideReason = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--reset-escalation') { args.resetAfterUserResolution = true; }
    else if (a === '--force') { args.force = true; }
    else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  return args;
}

function resolveWorkspaceRoot(statePath, explicitWorkspace) {
  if (explicitWorkspace) return path.resolve(explicitWorkspace);
  const parentDir = path.dirname(statePath);
  if (path.basename(parentDir) === '.wpreplica') {
    return path.resolve(parentDir, '..');
  }
  return process.cwd();
}

function parseJsonArg(raw, flagName) {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON passed to ${flagName}: ${err.message}`);
  }
}

function main() {
  const args = parseArgs(process.argv);
  if (!args.command || args.help || args.command === '--help' || args.command === '-h') {
    console.log([
      'WPReplica State Machine CLI (wpreplica-state)',
      '',
      'Commands:',
      '  init           --project <id> --live-url <url> [--state .wpreplica/state.json] [--force]',
      '  status         [--state .wpreplica/state.json]',
      '  set-meta       [--capabilities-json \'{...}\'] [--decisions-json \'{...}\']',
      '  approve-plan   [--state .wpreplica/state.json]',
      '  start-phase     --phase <0-9> [--reset-escalation] [--override-reason "<reason>"]',
      '  set-batches     --phase <0-9> --batches-json \'[{"id":"batch-1","routes":["/"]}]\'',
      '  record-evidence --phase <0-9> --label <name> [--report <path>] [--note "<text>"] [--metrics-json \'{...}\']',
      '  record-verdict     --phase <4-9> --verdict <PASS|FAIL> --report <path> [--batch <id>] [--reset-escalation] [--override-reason "<reason>"]',
      '  aggregate-batches  --phase <4-9> [--out .wpreplica/reports/phase-<N>-verdict.json] [--workspace <dir>] [--state .wpreplica/state.json]',
      '  complete-phase     --phase <0-9> [--workspace <dir>] [--override-reason "<documented live-site defect rationale>"] [--state .wpreplica/state.json]'
    ].join('\n'));
    process.exit(0);
  }

  const statePath = path.resolve(args.statePath);
  const workspaceRoot = resolveWorkspaceRoot(statePath, args.workspace);

  if (args.command === 'init') {
    if (fs.existsSync(statePath) && !args.force) {
      throw new Error(`State file already exists at ${statePath}. Resume existing migration or pass --force to reinitialize.`);
    }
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

  if (args.command === 'set-meta') {
    if (args.capabilitiesJson) {
      const caps = parseJsonArg(args.capabilitiesJson, '--capabilities-json');
      if (!caps || typeof caps !== 'object' || Array.isArray(caps)) {
        throw new Error('--capabilities-json must be a JSON object');
      }
      state.detectedCapabilities = { ...(state.detectedCapabilities || {}), ...caps };
    }
    if (args.decisionsJson) {
      const dec = parseJsonArg(args.decisionsJson, '--decisions-json');
      if (!dec || typeof dec !== 'object' || Array.isArray(dec)) {
        throw new Error('--decisions-json must be a JSON object');
      }
      state.userDecisions = { ...(state.userDecisions || {}), ...dec };
    }
    saveState(statePath, state);
    console.log(JSON.stringify({ updated: statePath, detectedCapabilities: state.detectedCapabilities, userDecisions: state.userDecisions }, null, 2));
    return;
  }

  if (args.command === 'approve-plan') {
    state.planApproved = true;
    saveState(statePath, state);
    console.log(JSON.stringify({ planApproved: true, statePath }, null, 2));
    return;
  }

  if (args.command === 'start-phase') {
    startPhase(state, args.phase, {
      resetAfterUserResolution: args.resetAfterUserResolution,
      overrideReason: args.overrideReason || null
    });
    saveState(statePath, state);
    console.log(JSON.stringify({ currentPhase: state.currentPhase, status: state.phases[String(state.currentPhase)].status }, null, 2));
    return;
  }

  if (args.command === 'record-evidence') {
    const metrics = args.metricsJson ? parseJsonArg(args.metricsJson, '--metrics-json') : null;
    recordPhaseEvidence(state, args.phase, {
      label: args.label,
      reportPath: args.reportPath || null,
      note: args.note || null,
      metrics
    });
    saveState(statePath, state);
    console.log(JSON.stringify({ phase: Number(args.phase), recordedEvidence: args.label }, null, 2));
    return;
  }

  if (args.command === 'set-batches') {
    const batches = parseJsonArg(args.batchesJson || '[]', '--batches-json');
    registerPhaseBatches(state, args.phase, batches);
    saveState(statePath, state);
    console.log(JSON.stringify({ phase: Number(args.phase), batchesCount: batches.length }, null, 2));
    return;
  }

  if (args.command === 'record-verdict') {
    if (args.batchId) {
      updateBatchVerdict(state, args.phase, args.batchId, {
        verdict: args.verdict,
        reportPath: args.reportPath,
        resetAfterUserResolution: args.resetAfterUserResolution
      });
    } else {
      recordJudgeVerdict(state, args.phase, {
        verdict: args.verdict,
        reportPath: args.reportPath,
        resetAfterUserResolution: args.resetAfterUserResolution,
        overrideReason: args.overrideReason || null
      });
    }
    saveState(statePath, state);
    console.log(JSON.stringify({ phase: Number(args.phase), batch: args.batchId || null, verdict: args.verdict, stateStatus: state.status }, null, 2));
    return;
  }

  if (args.command === 'aggregate-batches') {
    const res = aggregatePhaseBatches(state, args.phase, { workspaceRoot, outPath: args.out || null });
    saveState(statePath, state);
    console.log(JSON.stringify({
      phase: Number(args.phase),
      verdict: res.report.verdict,
      reportPath: res.storedReportPath,
      batchesAggregated: res.report.summary.batchesAggregated,
      checksExecuted: res.report.summary.checksExecuted
    }, null, 2));
    return;
  }

  if (args.command === 'complete-phase') {
    completePhase(state, args.phase, { workspaceRoot, overrideReason: args.overrideReason ?? null });
    saveState(statePath, state);
    console.log(JSON.stringify({ phase: Number(args.phase), status: 'done', overridden: Boolean(args.overrideReason), overallStatus: state.status }, null, 2));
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

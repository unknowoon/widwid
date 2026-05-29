export const meta = {
  name: 'cc-usage-widget-research',
  description: 'Research how to build a Windows widget showing Claude Code usage (5h session + per-minute tokens)',
  phases: [
    { title: 'Investigate', detail: '5 parallel agents: local data, existing tools, 5h-window mechanics, Windows widget tech, per-minute tracking' },
    { title: 'Verify', detail: 'Adversarially verify the riskiest technical claims (widget tech + 5h computation + tool reuse)' },
    { title: 'Synthesize', detail: 'Combine into a ranked recommendation + concrete implementation plan' },
  ],
}

const GROUNDING = [
  'CONTEXT — verified facts about THIS machine (Windows 11, user dir C:\\Users\\KOSCOM):',
  '- Claude Code stores per-session transcripts as JSONL at: C:\\Users\\KOSCOM\\.claude\\projects\\<project-slug>\\<session-uuid>.jsonl',
  '  (git-bash form: ~/.claude/projects/**/*.jsonl)',
  '- Each assistant message line is JSON with these relevant fields:',
  '    "timestamp": ISO8601 UTC e.g. "2026-01-28T04:03:35.745Z"',
  '    "sessionId": session uuid',
  '    "type": "user" | "assistant"',
  '    "message.model": e.g. "claude-opus-4-...", or "<synthetic>"',
  '    "message.usage": { "input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "server_tool_use": { "web_search_requests" } }',
  '- Other dirs present: ~/.claude/{sessions,statsig,history.jsonl,settings.json,todos,shell-snapshots}',
  '- The user is on Windows 11 Pro. Shell is PowerShell. Python may or may not be installed.',
  'GOAL the user wants:',
  '  A SMALL Windows desktop widget that, at a glance, shows current 5-hour session usage AND total session usage.',
  '  When the user CLICKS it for more info, it shows recent PER-MINUTE token usage (a live mini time-series).',
  '  Must auto-refresh. Investigate concrete methods and report feasibility.',
].join('\n')

const FIND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string', description: '3-5 sentence executive summary of findings' },
    keyFindings: { type: 'array', items: { type: 'string' }, description: 'Concrete, specific findings (facts, file formats, commands, APIs)' },
    recommendations: { type: 'array', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'string' }, description: 'Gotchas, unknowns, things that could be wrong' },
    sources: { type: 'array', items: { type: 'string' }, description: 'URLs, repo names, or local paths used' },
    details: { type: 'string', description: 'Long-form detail: code snippets, commands, exact formats, step-by-step' },
  },
  required: ['summary', 'keyFindings', 'recommendations', 'risks', 'details'],
}

const WIDGET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    options: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          stack: { type: 'string', description: 'Languages/frameworks/libs' },
          effort: { type: 'string', description: 'low/medium/high + why' },
          alwaysVisible: { type: 'string', description: 'Can it be a small always-on-top / desktop / taskbar widget? How?' },
          clickToExpand: { type: 'string', description: 'How click-to-expand for the per-minute view works' },
          autoRefresh: { type: 'string' },
          packaging: { type: 'string', description: 'How user installs/runs it (MSIX? exe? script? startup?)' },
          pros: { type: 'string' },
          cons: { type: 'string' },
        },
        required: ['name', 'stack', 'effort', 'alwaysVisible', 'clickToExpand', 'cons'],
      },
    },
    topPick: { type: 'string' },
    runnerUp: { type: 'string' },
    rationale: { type: 'string' },
    sources: { type: 'array', items: { type: 'string' } },
  },
  required: ['options', 'topPick', 'rationale'],
}

const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['confirmed', 'partly-correct', 'refuted', 'uncertain'] },
    evidence: { type: 'string', description: 'Specific evidence with sources' },
    correction: { type: 'string', description: 'If not fully confirmed, what is actually true' },
  },
  required: ['verdict', 'evidence'],
}

phase('Investigate')

const finders = await parallel([
  // 1. Local data extraction spec
  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the local-data-extraction specialist. Your job: produce a PRECISE spec for reading Claude Code usage from the local JSONL files on THIS Windows machine, sufficient to drive a widget.\n\n' +
    'Do this:\n' +
    '1. Read several real lines from the JSONL transcripts under C:\\Users\\KOSCOM\\.claude\\projects\\ (use the Bash or Read tool). Confirm the exact JSON shape of message.usage and which line types carry usage. Note how cache tokens vs input/output differ.\n' +
    '2. Determine how to identify "the current session" and "all sessions today".\n' +
    '3. Define how to aggregate tokens (and whether to count cache_read separately — it is cheap; explain the standard accounting).\n' +
    '4. Define how to bucket usage into 1-minute bins from the timestamps for the per-minute live view.\n' +
    '5. Investigate whether there is ANY local signal for the 5-hour rate-limit window reset time (check ~/.claude/sessions, statsig, settings.json, ~/.claude/*.json) OR whether the 5h block must be computed purely from message timestamps.\n' +
    '6. Check if Python is available (python --version) and whether jq exists; recommend the most portable parsing approach on Windows (PowerShell native JSON vs python vs node).\n' +
    'Give exact field paths, sample commands, and a pseudo-algorithm. Be concrete.',
    { label: 'local-data-spec', phase: 'Investigate', schema: FIND_SCHEMA }
  ),

  // 2. Existing tools to reuse
  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the prior-art / existing-tools researcher. Use WebSearch and WebFetch (load them via ToolSearch: query "select:WebSearch,WebFetch").\n\n' +
    'Find existing open-source tools that already read Claude Code usage so we can REUSE or FORK rather than build from scratch. Investigate at least:\n' +
    '- "ccusage" (npm package, ryoppippi/ccusage) — what it reads, does it have a --blocks / 5-hour window feature, JSON output mode, a live/blocks --live monitor, can it be invoked from a script and parsed?\n' +
    '- "Claude-Code-Usage-Monitor" / "claude-monitor" (Maciek-roboblog, Python/pip) — features, 5h block tracking, Windows support.\n' +
    '- "CCSeva", "ccusage menubar/tray", "viberank", "claude-usage" VSCode extensions, and any Windows tray apps.\n' +
    'For each: what data source, does it compute the 5-hour block, does it output machine-readable data we can feed a widget, license, Windows compatibility, last-updated/maintenance.\n' +
    "Key question to answer: should the widget shell out to a tool's JSON output (e.g. the ccusage blocks --json / --live command) for the data layer, or read JSONL directly? Give the exact command(s) if a tool provides JSON output.",
    { label: 'existing-tools', phase: 'Investigate', schema: FIND_SCHEMA }
  ),

  // 3. 5-hour window + total session semantics
  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the rate-limit-semantics researcher. Use WebSearch/WebFetch (load via ToolSearch "select:WebSearch,WebFetch").\n\n' +
    'Clarify precisely what "5-hour session" usage means for Claude Code so the widget main number is correct:\n' +
    '- How Claude / Claude Code "session" rate-limit windows work: the 5-hour rolling window, when it starts (first message rounds down to the hour?), when it resets, and the separate weekly limit. Cite Anthropic docs / help center.\n' +
    '- How ccusage defines a "block" (5-hour billing/session block) and how it picks the ACTIVE block and computes time-remaining and burn rate.\n' +
    '- What "total session usage" likely means here (cumulative tokens/cost across the current session or across the day) and how to present both the 5h-window number and a total.\n' +
    '- Whether usage limits are expressed in tokens, messages, or a percentage, and whether the plan (Pro/Max) matters for showing "% of limit". If a %-of-limit is desired, what are the known token/usage caps per window for Pro vs Max plans (cite sources, flag uncertainty).\n' +
    'Be explicit about what is documented vs community-reverse-engineered.',
    { label: '5h-window-semantics', phase: 'Investigate', schema: FIND_SCHEMA }
  ),

  // 4. Windows widget technology options
  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the Windows-widget-technology architect. Use WebSearch/WebFetch where useful (load via ToolSearch "select:WebSearch,WebFetch") and your own expertise.\n\n' +
    'Compare concrete ways to build a SMALL, always-visible Windows 11 desktop widget that shows a couple of numbers and expands on click to a per-minute mini-chart, auto-refreshing every few seconds. Evaluate each option on: always-visible-ness (desktop/always-on-top/tray/taskbar), click-to-expand, auto-refresh, charting ability, packaging/install friction on Windows 11, and dev effort. Cover at minimum:\n' +
    '- Native Windows 11 Widgets (Widgets Board): widget provider + Adaptive Cards + MSIX packaging. Is a custom 3rd-party widget realistic? What are the hard requirements (packaged app, COM widget provider, Dev Home)?\n' +
    '- Rainmeter skin (Lua/measures) reading a data file.\n' +
    '- WPF or WinUI 3 (C#/.NET) always-on-top borderless window + click-to-expand panel + LiveCharts/ScottPlot.\n' +
    '- System tray app (.NET NotifyIcon or Python pystray) with a popup window.\n' +
    '- Electron / Tauri small frameless window.\n' +
    '- Python (tkinter/PyQt/customtkinter) mini window.\n' +
    '- PowerShell + WinForms quick widget.\n' +
    'Recommend a top pick and a runner-up optimized for: low friction, small always-on-top widget, click-to-expand per-minute chart, easy for a developer to build and auto-start on login. Fill the structured options array thoroughly.',
    { label: 'widget-tech', phase: 'Investigate', schema: WIDGET_SCHEMA }
  ),

  // 5. Per-minute live tracking mechanics
  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the live per-minute-tracking engineer.\n\n' +
    'Design how to track and display RECENT per-minute token usage that updates live:\n' +
    '- How to efficiently detect new data: poll the JSONL files on an interval vs file-watching (FileSystemWatcher on .NET, watchdog on Python). Handle the fact that Claude Code APPENDS lines to the active session file.\n' +
    '- How to find the active/most-recently-modified session file(s) and read only new bytes (tail), so it stays fast as files grow large.\n' +
    '- How to aggregate appended usage entries into 1-minute buckets keyed by timestamp, keep a rolling window (e.g., last 30-60 minutes), and compute a current burn rate (tokens/min).\n' +
    '- Refresh cadence recommendation (the data is append-on-turn, not continuous — so per-minute granularity is the practical floor; explain).\n' +
    '- Concurrency/locking concerns reading a file Claude Code is writing on Windows.\n' +
    'Give a concrete algorithm and small code sketches (PowerShell and/or Python and/or Node) for the tail+bucket logic.',
    { label: 'per-minute-tracking', phase: 'Investigate', schema: FIND_SCHEMA }
  ),
])

const localData = finders[0]
const tools = finders[1]
const semantics = finders[2]
const widgetTech = finders[3]
const perMinute = finders[4]

phase('Verify')

const claims = [
  {
    key: 'native-widget-feasibility',
    text: 'Claim about native Windows 11 Widgets feasibility for a 3rd-party custom widget. topPick=' + (widgetTech ? widgetTech.topPick : 'n/a') + ' rationale=' + (widgetTech ? widgetTech.rationale : 'n/a'),
    prompt: 'Adversarially verify whether building a CUSTOM third-party Windows 11 Widget (Widgets Board) is realistically low-effort for an individual developer, vs requiring MSIX packaging + a COM widget provider + app registration. Use WebSearch/WebFetch (ToolSearch "select:WebSearch,WebFetch"). Default to skeptical. State the real requirements and whether the workflow top widget pick is sound.',
  },
  {
    key: '5h-window-computation',
    text: 'Claim about how the 5-hour window is computed: ' + (semantics ? semantics.summary : 'n/a'),
    prompt: 'Adversarially verify how the Claude Code 5-hour session window actually works (start/reset timing, rounding, token vs message based) and whether it can be reliably computed from local JSONL timestamps alone. Use WebSearch/WebFetch. Distinguish documented fact from community guesswork. Note what cannot be known locally (e.g., exact plan caps).',
  },
  {
    key: 'ccusage-reuse',
    text: 'Claim that an existing tool (e.g. ccusage) can supply machine-readable 5h-block + live data: ' + (tools ? tools.summary : 'n/a'),
    prompt: 'Adversarially verify whether ccusage (or the named alternative) genuinely provides a machine-readable JSON output for the active 5-hour block and live/recent usage that a widget could call on Windows, including the EXACT command and whether Node/npx is required. Use WebSearch/WebFetch. If the command/flags are wrong or version-dependent, correct them.',
  },
]

const verdicts = await parallel(
  claims.map((c) => () =>
    agent(c.prompt + '\n\nClaim under test:\n' + c.text, {
      label: 'verify:' + c.key,
      phase: 'Verify',
      schema: VERDICT_SCHEMA,
    }).then((v) => Object.assign({ key: c.key }, v))
  )
)

phase('Synthesize')

const dossier = JSON.stringify({
  localData: localData,
  existingTools: tools,
  fiveHourSemantics: semantics,
  widgetTech: widgetTech,
  perMinuteTracking: perMinute,
  verifications: verdicts.filter(Boolean),
}, null, 2)

const report = await agent(
  GROUNDING + '\n\n' +
  'YOU ARE: the lead architect writing the FINAL recommendation report for the user (a developer on Windows 11). Below is the full research dossier from 5 specialist agents plus adversarial verifications. SYNTHESIZE it — do not just concatenate. Where verifications corrected a finding, use the corrected version and say so.\n\n' +
  'Write a clear, well-structured MARKDOWN report in KOREAN (the user wrote in Korean) with these sections:\n' +
  '1. 결론 먼저 (TL;DR): the single recommended approach in 3-4 sentences.\n' +
  '2. 데이터 소스 (Data layer): exactly where/how the widget gets numbers — recommend reading local JSONL directly vs shelling out to ccusage, with the concrete command/field paths. Cover the 5h-window number, total session number, and per-minute series.\n' +
  '3. 위젯 구현 방식 비교 (Widget options): a compact ranked comparison table of the realistic Windows widget approaches with effort/pros/cons, then the top pick + runner-up and WHY.\n' +
  '4. 권장 아키텍처 (Recommended architecture): a small diagram-in-text of components (data collector -> data file/IPC -> widget UI -> click-expand chart view), refresh cadence, auto-start on login.\n' +
  '5. 5시간 창 계산법 (How the 5h window is computed) and important caveats about what can/can not be known locally.\n' +
  '6. 단계별 구현 계획 (Step-by-step build plan): numbered, concrete, MVP-first, that a developer could start today.\n' +
  '7. 리스크 / 주의사항 and 2-3 alternative approaches if the top pick is rejected.\n\n' +
  'Be specific and actionable. Prefer the lowest-friction approach that still meets: small always-visible widget, click-to-expand per-minute view, auto-refresh. Include real commands and code-sketch snippets where helpful.\n\n' +
  '=== RESEARCH DOSSIER ===\n' + dossier,
  { label: 'synthesize-report', phase: 'Synthesize' }
)

return { report: report, verdicts: verdicts.filter(Boolean) }

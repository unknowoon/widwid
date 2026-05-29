export const meta = {
  name: 'maximize-usage-data',
  description: 'Find every viable way to get MORE/more-authoritative Claude Code usage data than reading JSONL',
  phases: [
    { title: 'Investigate', detail: '5 agents: local files, statusline hook, api/creds/headers, OTel telemetry, JSONL maximization' },
    { title: 'Verify', detail: 'Adversarially verify the highest-value leads (statusline rate_limits, creds/API, tier->caps)' },
    { title: 'Synthesize', detail: 'Ranked upgrade path for the widget + risk callouts + what stays impossible' },
  ],
}

const GROUNDING = [
  'CONTEXT — Windows 11, user dir C:\\Users\\KOSCOM. There is a working Tauri 2 widget at widwid\\cc-usage-widget that currently reads usage ONLY from local JSONL transcripts (~/.claude/projects/**/*.jsonl): dedup by message.id, computes a ccusage-style 5h block ESTIMATE, today total, per-minute buckets. File scan limited to last 26h.',
  '',
  'GOAL: maximize the usage data the widget can show — ideally the AUTHORITATIVE values that the JSONL does NOT contain: real 5-hour AND 7-day(weekly) used-percentage, the real reset timestamps, plan caps, cost, all-time/historical totals, per-model breakdown.',
  '',
  'VERIFIED PRIOR FINDINGS (from earlier research this session):',
  '- True "% of limit" and the server real reset time are NOT in the JSONL. The only authoritative source named so far is Claude Code own /usage and /status, which expose a rate_limits object with five_hour and seven_day windows, each having used_percentage and resets_at. Open question: can an external program (the widget) obtain that object?',
  '- Anthropic publishes NO exact token caps per plan; limits are framed in compute-hours/messages and drift over time.',
  '',
  'LOCAL RECON FACTS (this machine, just gathered):',
  '- ~/.claude/.credentials.json contains a claudeAiOauth object with KEYS: accessToken, refreshToken, expiresAt, scopes, rateLimitTier, subscriptionType. (So plan tier + rate-limit tier are known locally.) DO NOT print token values.',
  '- ~/.claude.json (large) has KEYS incl: subscriptionType-ish, billingType, amount_minor_units, currency, cost_note, cachedExtraUsageDisabledReason, cachedStatsigGates, cachedGrowthBookFeatures, claudeCodeFirstTokenDate, claudeCodeTrialEndsAt, accountUuid, activated.',
  '- ~/.claude/settings.json is minimal: {autoUpdatesChannel, theme}. NO statusLine configured, NO telemetry env set. So a statusLine hook could be ADDED.',
  '- Other ~/.claude dirs: statsig, cache, sessions, history.jsonl, file-history, shell-snapshots, debug, ide, plugins.',
  '- Claude Code is the v2.x CLI (binary "claude"); Node v22 installed.',
  '',
  'SAFETY: redact/secret-handle any tokens. Flag any method that requires sending the subscription OAuth token to a network endpoint as a RISK (ToS / account-safety). Prefer local, offline, read-only methods.',
].join('\n')

const METHOD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    methods: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          obtains: { type: 'string', description: 'exactly what data this yields (e.g., authoritative 5h used_percentage + resets_at)' },
          source_type: { type: 'string', description: 'local-file | cli | statusline-hook | api | otel | jsonl | other' },
          fidelity: { type: 'string', description: 'authoritative | estimate | partial' },
          offline: { type: 'boolean', description: 'true if no network egress required' },
          windows_ok: { type: 'string', description: 'works on Windows 11? caveats' },
          integration: { type: 'string', description: 'how the Tauri widget would consume it' },
          risks: { type: 'string' },
          confidence: { type: 'string', description: 'high | medium | low' },
        },
        required: ['name', 'obtains', 'source_type', 'fidelity', 'offline', 'confidence'],
      },
    },
    keyFindings: { type: 'array', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'string' } },
    details: { type: 'string', description: 'long-form: exact files/fields/commands/code, with samples (secrets redacted)' },
  },
  required: ['summary', 'methods', 'details'],
}

const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['confirmed', 'partly-correct', 'refuted', 'uncertain'] },
    evidence: { type: 'string' },
    correction: { type: 'string' },
  },
  required: ['verdict', 'evidence'],
}

phase('Investigate')

const finders = await parallel([
  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the local-files investigator. Exhaustively inspect THIS machine for any usage/limit/cost/plan data BEYOND projects JSONL. Use Read/Bash/Grep locally.\n' +
    'Specifically:\n' +
    '1. Read ~/.claude/.credentials.json — report what rateLimitTier and subscriptionType VALUES are (e.g., does subscriptionType say max/pro; what is rateLimitTier). DO NOT print accessToken/refreshToken values. Note expiresAt.\n' +
    '2. Inspect ~/.claude.json for usage/billing/limit fields: billingType, amount_minor_units, currency, cost_note, cachedExtraUsageDisabledReason, cachedStatsigGates, cachedGrowthBookFeatures, claudeCodeFirstTokenDate, claudeCodeTrialEndsAt, and ANY key matching usage/limit/quota/rate/token/cost/percent/reset. Print the relevant key/values (redact ids/secrets).\n' +
    '3. Scan ~/.claude/{statsig,cache,sessions,history.jsonl,session-env} for any usage/limit/rate cache (statsig gates may encode plan limits). Report what is there.\n' +
    'Conclude: which AUTHORITATIVE or useful data is recoverable purely from local files (plan tier, caps hints, cost, reset). Fill the methods[] array.',
    { label: 'local-files', phase: 'Investigate', schema: METHOD_SCHEMA }
  ),

  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the statusline/CLI investigator. Use WebSearch/WebFetch (ToolSearch "select:WebSearch,WebFetch") + local checks.\n' +
    'Answer precisely, citing current Claude Code docs (code.claude.com / docs.anthropic.com / docs.claude.com):\n' +
    '1. What JSON does Claude Code pass to a statusLine command on stdin? Enumerate fields. CRUCIALLY: does it include a rate_limits object (five_hour / seven_day with used_percentage and resets_at), and a cost/total_tokens object? Quote the schema.\n' +
    '2. If yes: a tiny statusLine command (script) configured in settings.json could WRITE that JSON to a file (e.g., %LOCALAPPDATA%\\ccwidget\\status.json) every time Claude Code refreshes the statusline. The widget then reads that file for AUTHORITATIVE 5h/7d % + reset. Detail this hook: exact settings.json statusLine config on Windows, a sample capturer script, refresh cadence, and whether it works when no statusline is visible.\n' +
    '3. Is there any `claude` CLI subcommand/flag to print usage/limits as JSON headlessly (e.g., a usage/status/--json mode)? \n' +
    '4. /usage and /status: where do they source rate_limits from (API call at invocation? cached?).\n' +
    'Fill methods[] with the statusline-hook approach and any CLI approach, rating fidelity/feasibility.',
    { label: 'statusline-cli', phase: 'Investigate', schema: METHOD_SCHEMA }
  ),

  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the API / credentials / headers investigator. Use WebSearch/WebFetch. Be SAFETY-FIRST and skeptical.\n' +
    '1. Anthropic API rate-limit response headers: enumerate the unified/standard headers (e.g., anthropic-ratelimit-unified-5h-*, -reset, retry-after, request-id). Are these ever written to disk by Claude Code (debug logs under ~/.claude/debug)? If so, the widget could parse them.\n' +
    '2. The local claudeAiOauth accessToken (subscription token, scopes present): is there any documented/known endpoint that returns subscription usage or rate-limit status? Assess fidelity AND the ToS / account-safety RISK of a widget sending that token to any endpoint. Default to advising AGAINST it unless clearly sanctioned.\n' +
    '3. Could the widget make a tiny throttled real API call and just read the returned rate-limit headers (without doing real work)? Cost/ToS implications.\n' +
    'Fill methods[] but mark network/credential approaches with explicit risks and lower confidence unless safe.',
    { label: 'api-creds-headers', phase: 'Investigate', schema: METHOD_SCHEMA }
  ),

  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the OpenTelemetry / observability investigator. Use WebSearch/WebFetch + docs.\n' +
    '1. Claude Code OTel: with CLAUDE_CODE_ENABLE_TELEMETRY=1 and OTEL_* env, what METRICS and EVENTS does Claude Code emit? Enumerate (e.g., claude_code.token.usage, claude_code.cost.usage, session, api_request, and any rate-limit/quota gauge). Quote metric names + attributes from docs.\n' +
    '2. Does ANY emitted metric/event carry the rate-limit used_percentage or reset (vs only counters we already get from JSONL)?\n' +
    '3. Practical local pipeline: run a tiny local OTLP receiver (e.g., otel-collector with a file/prometheus exporter, or a minimal local HTTP listener) so the widget reads metrics with NO external network egress. Windows feasibility + setup steps.\n' +
    '4. Tradeoff vs just reading JSONL: does OTel add anything the JSONL lacks? Be honest.\n' +
    'Fill methods[] for the OTel approach.',
    { label: 'otel', phase: 'Investigate', schema: METHOD_SCHEMA }
  ),

  () => agent(
    GROUNDING + '\n\n' +
    'YOU ARE: the JSONL-maximization engineer. Determine the MOST COMPLETE picture derivable purely from local transcripts, and how to do it efficiently. Use Bash/Read locally on ~/.claude/projects and analysis.\n' +
    '1. Dropping/extending the 26h file filter: compute ALL-TIME totals and a true 7-DAY rolling (weekly) total + an Opus-only weekly sub-total (the documented second limit). Performance: how to keep full-history reads fast (byte-offset tail + cached aggregates / a sidecar index). \n' +
    '2. Per-model breakdown and cost: map model+token-type to public per-million pricing to show $ cost (ccusage-style). Where to get current prices.\n' +
    '3. Combine with the LOCAL plan info (rateLimitTier / subscriptionType from credentials): can we turn token totals into a plausible "% of limit" using known/observed caps? What is the most honest way to present a % from JSONL alone.\n' +
    '4. ccusage-style block max heuristic as a % proxy: pros/cons.\n' +
    'Fill methods[] with concrete JSONL-only enhancements, with perf notes and honest fidelity labels.',
    { label: 'jsonl-max', phase: 'Investigate', schema: METHOD_SCHEMA }
  ),
])

const localFiles = finders[0]
const statusline = finders[1]
const apiCreds = finders[2]
const otel = finders[3]
const jsonlMax = finders[4]

phase('Verify')

const claims = [
  {
    key: 'statusline-rate-limits',
    prompt: 'Adversarially verify whether Claude Code current versions pass a rate_limits object (with used_percentage and resets_at for five_hour and seven_day) to the statusLine command JSON on stdin, AND whether a custom statusLine command can therefore capture authoritative limit data to a file. Use WebSearch/WebFetch on the official statusline docs. Quote the exact JSON schema fields. If rate_limits is NOT in the statusline input, say so and identify what IS available there (cost, tokens, model, session).',
    text: 'Claim: a statusLine hook can capture authoritative rate_limits. Finder summary: ' + (statusline ? statusline.summary : 'n/a'),
  },
  {
    key: 'creds-api-usage',
    prompt: 'Adversarially verify whether the local claudeAiOauth subscription token can be used to fetch authoritative usage/limit data from any endpoint, AND whether doing so from a third-party widget is safe/permitted. Use WebSearch/WebFetch. Default to: this is risky/unsanctioned unless proven otherwise. State the safest authoritative alternative.',
    text: 'Claim about using local OAuth creds / API for usage. Finder summary: ' + (apiCreds ? apiCreds.summary : 'n/a'),
  },
  {
    key: 'tier-to-caps',
    prompt: 'Adversarially verify whether rateLimitTier / subscriptionType (from credentials) + public info can be reliably mapped to concrete numeric token caps to compute a real "% of 5h/weekly limit". Use WebSearch/WebFetch. Anthropic does not publish exact token caps and they drift; assess how unreliable a tier->caps mapping is. Conclude whether a JSONL-only % can ever be authoritative.',
    text: 'Claim: local tier info enables a real % of limit. Finder summaries: ' + (localFiles ? localFiles.summary : '') + ' | ' + (jsonlMax ? jsonlMax.summary : ''),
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
  localFiles: localFiles,
  statusline: statusline,
  apiCreds: apiCreds,
  otel: otel,
  jsonlMax: jsonlMax,
  verifications: verdicts.filter(Boolean),
}, null, 2)

const report = await agent(
  GROUNDING + '\n\n' +
  'YOU ARE: the lead architect. Synthesize the dossier (5 finders + adversarial verifications) into a FINAL Korean markdown report answering: "어떻게 하면 위젯이 사용량 데이터를 최대한(특히 권위 있는 한도 %·리셋·주간·비용) 가져올 수 있나?" Use corrected facts where verification overrode a finder. Sections:\n' +
  '1. 결론 먼저: the single best upgrade to maximize authoritative data, in 3-4 sentences.\n' +
  '2. 방법별 비교표: a ranked table of every viable method (열: 방법 / 얻는 데이터 / 신뢰도(권위/추정) / 오프라인 / Windows / 통합 난이도 / 리스크). Rank by (fidelity x feasibility x low-risk).\n' +
  '3. 권장 업그레이드 경로: concrete, ordered. Most likely: (a) add a statusLine hook capturing rate_limits to a file IF verification confirms it; (b) read plan tier from credentials; (c) extend JSONL to all-time/7-day/cost. Give exact settings.json config, capturer script sketch, and how the widget consumes each.\n' +
  '4. 하지 말 것 / 리스크: credential/API/network approaches and ToS/account-safety; what to avoid.\n' +
  '5. 로컬에서 끝내 불가능한 것: be explicit about residual limits.\n' +
  'Be concrete with file paths, fields, commands, and code sketches.\n\n' +
  '=== DOSSIER ===\n' + dossier,
  { label: 'synthesize', phase: 'Synthesize' }
)

return { report: report, verdicts: verdicts.filter(Boolean) }

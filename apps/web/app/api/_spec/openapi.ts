/**
 * The machine-readable contract for every route Studio serves. #83.
 *
 * This object, not the YAML beside it, is what the tests read: `test/unit/openapi.test.ts` calls each real
 * handler and validates its response against the schema declared here, and it fails if the checked-in
 * `docs/openapi.yaml` is not the emission of this object. So the published document cannot drift into
 * describing an API the code does not have — a hand-written YAML next to hand-written expectations would
 * let both be wrong in different directions.
 *
 * Every field here comes from reading the handler and the row types it returns, not from the README's
 * table: amounts are the decimal strings `pg` hands back for `numeric(30,7)` (hard rule: stroops on-chain,
 * decimal strings in TypeScript), and a `Date` becomes an ISO string when `Response.json` serialises it.
 */

/** The JSON Schema subset this file uses — OpenAPI 3.1 schemas are JSON Schema 2020-12. */
export interface Schema {
  type?: string | string[];
  description?: string;
  format?: string;
  pattern?: string;
  enum?: readonly (string | number | boolean | null)[];
  minimum?: number;
  maximum?: number;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  anyOf?: Schema[];
  $ref?: string;
}

type Parameter = {
  name: string;
  in: "path" | "query";
  required?: boolean;
  description?: string;
  schema: Schema;
};

/** `x-internal` is our own marker: a route only `studio-cron` or an operator calls, behind `CRON_SECRET`. */
type Operation = {
  operationId: string;
  tags: readonly string[];
  summary: string;
  description?: string;
  "x-internal"?: boolean;
  parameters?: Parameter[];
  requestBody?: { required: boolean; content: { "application/json": { schema: Schema } } };
  responses: Record<string, { description: string; content?: { "application/json": { schema: Schema } } }>;
};

const PACT_ID = "^[0-9a-fA-F]{64}$";
const ADDRESS = "^G[A-Z2-7]{55}$";
const DECIMAL = "^-?[0-9]+(\\.[0-9]+)?$";
const CURSOR = "^[A-Za-z0-9_-]+$";

const json = (schema: Schema) => ({ "application/json": { schema } });
const error = { description: "The reason, in a sentence a caller can show the user.", content: json({ $ref: "#/components/schemas/Error" }) };

const pact = {
  type: "object",
  description: "One row of `pacts` (migrations/001_core.sql). Amounts are decimal strings; deadlines are ledger numbers.",
  required: [
    "pact_id", "mode", "buyer", "seller", "resource_url", "cap", "condition_hash", "condition",
    "metered", "silence", "state", "verdict_deadline", "settle_deadline", "to_seller", "to_buyer",
    "created_at", "updated_at",
  ],
  properties: {
    pact_id: { type: "string", pattern: PACT_ID },
    mode: { type: "string", enum: ["exact-refund", "escrow"], description: "M0 and M2 only — there is no third mode." },
    buyer: { type: "string", pattern: ADDRESS },
    seller: { type: "string", pattern: ADDRESS },
    resource_url: { type: "string" },
    cap: { type: "string", pattern: DECIMAL, description: "numeric(30,7): the most that can leave escrow." },
    condition_hash: { type: "string", pattern: PACT_ID },
    condition: { type: "object", additionalProperties: true, description: "The condition the verifier checks, as stored." },
    metered: { type: "boolean" },
    silence: { type: ["string", "null"], enum: ["refund", "pay", null], description: "What the deadline settles on if the verifier says nothing." },
    state: { type: "string", enum: ["funded", "paid", "allowed", "denied", "settled", "released", "refunded"] },
    verdict_deadline: { type: ["integer", "null"] },
    settle_deadline: { type: ["integer", "null"] },
    to_seller: { type: "string", pattern: DECIMAL },
    to_buyer: { type: "string", pattern: DECIMAL },
    created_at: { type: "string", format: "date-time", description: "When the pact was opened; the keyset cursor pages on this." },
    updated_at: { type: "string", format: "date-time" },
  },
} satisfies Schema;

const pactEvent = {
  type: "object",
  description: "One indexed chain event, oldest first.",
  required: ["id", "pact_id", "stage", "tx_hash", "ledger", "data"],
  properties: {
    id: {
      type: "string",
      pattern: "^[0-9]+$",
      description:
        "`pact_events.id` is a `bigserial`, and `pg` returns 8-byte integers as decimal strings so a value above `Number.MAX_SAFE_INTEGER` cannot lose digits. Sort on it: it is the index order the timeline is written in.",
    },
    pact_id: { type: "string", pattern: PACT_ID },
    stage: { type: "string", enum: ["opened", "paid", "verdict", "settled", "meter_closed", "released", "refunded"] },
    tx_hash: { type: ["string", "null"] },
    ledger: { type: ["integer", "null"] },
    data: { type: "object", additionalProperties: true, description: "The event's own fields: `cap`, `verdict`, `amount`, `to_seller`, `to_buyer` as stroop strings." },
  },
} satisfies Schema;

const sourceFailure = {
  type: "object",
  description: "One source this pass could not read. Its cursor did not move, so nothing it had not read was marked as read.",
  required: ["source", "reason", "cursor", "oldestLedger", "message"],
  properties: {
    source: { type: "string", description: "`pact`, or `refund_vault:<contract>`." },
    reason: { type: "string", enum: ["outsideRetention", "readFailed"], description: "`outsideRetention` will not fix itself: it needs /api/backfill with a history source." },
    cursor: { type: "integer", description: "The ledger this source's pass stopped at." },
    oldestLedger: { type: "integer", description: "The oldest ledger the RPC still keeps." },
    message: { type: "string" },
  },
} satisfies Schema;

const syncResult = {
  type: "object",
  required: ["source", "fromLedger", "toLedger", "indexed", "deferred"],
  properties: {
    source: { type: "string" },
    fromLedger: { type: "integer" },
    toLedger: { type: "integer" },
    indexed: { type: "integer" },
    deferred: { type: "integer", description: "Events whose pact row does not exist yet; held in `deferred_events` and replayed by later passes." },
  },
} satisfies Schema;

const syncReport = {
  type: "object",
  description: "One indexing pass over every source.",
  required: ["sources", "failures", "replayed", "deferred"],
  properties: {
    sources: { type: "array", items: syncResult },
    failures: { type: "array", items: sourceFailure, description: "Empty when every source could be read." },
    replayed: { type: "integer", description: "Deferred events this pass's replay wrote." },
    deferred: { type: "integer", description: "Deferred events still waiting after the replay." },
  },
} satisfies Schema;

const anchorResult = {
  type: "object",
  description: "A batch that was written to the chain. `null` from the route means there was nothing to anchor.",
  required: ["batchId", "root", "leaves", "anchorTx", "anchoredLedger"],
  properties: {
    batchId: { type: "integer" },
    root: { type: "string", description: "The Merkle root of the batch, as anchored." },
    leaves: { type: "integer" },
    anchorTx: { type: "string" },
    anchoredLedger: { type: "integer" },
  },
} satisfies Schema;

const probe = {
  type: "object",
  description: "One signal, measured from its own source. A signal whose source could not be read reports failing with no value — never a silent pass, never an invented 0.",
  required: ["name", "ok"],
  properties: {
    name: { type: "string", description: "`sponsor_balance`, `indexer_lag`, `pending_certificates`, `verifier_error_rate`, `anchor_verification` — or a name a newer probe added." },
    ok: { type: "boolean" },
    value: { type: "number", description: "Absent when the signal could not be measured." },
    threshold: { type: "number" },
    configSource: { type: "string", description: "Where the threshold came from: the default, or the variable that overrode it." },
    alert: { type: "string" },
    unhealthySince: { type: "string", description: "ISO timestamp of the first failing run this streak began with." },
    alertCount: { type: "integer", description: "How many checks in a row this signal has failed, this one included." },
  },
} satisfies Schema;

const metrics = {
  type: "object",
  description: "The readings the probes were computed from, so an alert can be checked without re-measuring.",
  properties: {
    sponsorBalanceXlm: { type: "number" },
    indexerLagLedgers: { type: "number" },
    rpcRetentionLedgers: { type: "number" },
    indexerLagSeconds: { type: "number" },
    pendingCertificatesCount: { type: "number" },
    verifierTotalRequests: { type: "number" },
    verifierErrorRequests: { type: "number" },
  },
} satisfies Schema;

const certificate = {
  type: "object",
  description: "A receipt certificate: `pending` until its batch is anchored, then `anchored` with the proof and the batch id to verify on-chain.",
  required: ["pactId", "transition", "toSeller", "toBuyer", "leaf", "leafInput", "status", "receiptAnchor", "txs"],
  properties: {
    pactId: { type: "string", pattern: PACT_ID },
    transition: { type: "string", enum: ["paid", "settled", "released", "refunded"] },
    toSeller: { type: "string", pattern: DECIMAL },
    toBuyer: { type: "string", pattern: DECIMAL },
    envelopeHash: { type: "string", pattern: PACT_ID },
    leaf: { type: "string", pattern: PACT_ID, description: "The Merkle leaf: hash of `leafInput`." },
    leafInput: {
      type: "object",
      description: "The leaf's exact inputs, so anyone can recompute `leaf`. Amounts here are stroops, not decimal strings.",
      required: ["transition", "toSellerStroops", "toBuyerStroops", "envelopeHash", "ledger"],
      properties: {
        transition: { type: "string" },
        toSellerStroops: { type: "string", pattern: DECIMAL },
        toBuyerStroops: { type: "string", pattern: DECIMAL },
        envelopeHash: { type: ["string", "null"] },
        ledger: { type: ["integer", "null"] },
      },
    },
    status: { type: "string", enum: ["pending", "anchored"] },
    proof: { type: "array", items: { type: "string" }, description: "Only when anchored." },
    batchId: { type: "integer", description: "The ReceiptAnchor batch id: pass it with `leaf` and `proof` to `verify_receipt`. Only when anchored." },
    root: { type: "string", description: "The anchored Merkle root this proof runs against. Only when anchored." },
    receiptAnchor: { type: "string", description: "The contract id the proof is verified against (`RECEIPT_ANCHOR_ID`)." },
    anchorTx: { type: "string" },
    anchoredLedger: { type: "integer" },
    onChainVerified: { type: "boolean", description: "Present when the certificate was anchored: what `verify_receipt` answered when this response was built." },
    txs: { type: "array", items: { type: "object", required: ["stage", "hash"], properties: { stage: { type: "string" }, hash: { type: "string" } } } },
  },
} satisfies Schema;

/** Every shape more than one response uses. A route answers with these; the document names them once. */
const schemas: Record<string, Schema> = {
  Error: {
    type: "object",
    description: "A refusal. The reason names the parameter or the missing row, because a bare status makes a program guess.",
    required: ["error"],
    properties: { error: { type: "string" } },
  },
  ReleaseSubmitted: {
    type: "object",
    description: "A release was handed to the sponsor and submitted. The pact's row changes at Studio's next sync.",
    required: ["status", "pactId", "transaction", "feeStroops"],
    properties: {
      status: { type: "string", enum: ["submitted"] },
      pactId: { type: "string", pattern: PACT_ID },
      transaction: { type: "string", description: "The transaction hash the sponsor returned." },
      feeStroops: { type: ["integer", "null"], description: "The fee the sponsor reported paying, in stroops of XLM, when it reports one." },
    },
  },
  ReleaseRefusal: {
    type: "object",
    description: "Why nothing was sent. `error` is a sentence for a person; `reason` is the same thing for a program.",
    required: ["error", "reason"],
    properties: {
      error: { type: "string" },
      reason: {
        type: "string",
        enum: ["bad-id", "throttled", "unknown-pact", "closed-on-chain", "not-releasable", "rejected", "chain-unreachable", "no-sponsor", "sponsor-refused", "sponsor-unreachable"],
      },
      opensAtLedger: { type: ["integer", "null"], description: "With `not-releasable`: the first ledger at which release succeeds if nothing else happens, when Studio's index knows it." },
      currentLedger: { type: ["integer", "null"], description: "With `not-releasable`: the chain's ledger when asked, when it could be read." },
      code: { type: "integer", description: "With `rejected`: the contract's error number." },
      command: { type: "string", description: "With `no-sponsor`: the Stellar CLI command that sends the same call." },
      retryAfterSeconds: { type: "integer", description: "With `throttled`, or a sponsor refusal that named a wait. Also sent as `Retry-After`." },
    },
  },
  CanaryRun: {
    type: "object",
    description: "One live canary pact, as `pactwright canary` reports it.",
    required: ["ok", "durationMs", "startedAt"],
    properties: {
      ok: { type: "boolean", description: "True only when the receipt verified and the verifier signed an ALLOW." },
      failedAt: { type: ["string", "null"], enum: ["offer", "buy", "receipt", "evidence", "verdict", "sweep", null] },
      error: { type: ["string", "null"], description: "Why that step failed; stored up to 300 characters." },
      pactId: { type: ["string", "null"], pattern: "^[0-9a-fA-F]{64}$" },
      paymentTx: { type: ["string", "null"], pattern: "^[0-9a-fA-F]{64}$" },
      verdict: { type: ["string", "null"], enum: ["ALLOW", "DENY", null] },
      envelopeRef: { type: ["string", "null"], description: "The verifier's envelope reference; its sha256 is kept." },
      swept: { type: ["boolean", "null"], description: "Whether the test USDC went back to the buyer." },
      durationMs: { type: "integer", minimum: 0 },
      startedAt: { type: "string", format: "date-time" },
    },
  },
  CanaryRecorded: {
    type: "object",
    required: ["recorded", "ok"],
    properties: { recorded: { type: "boolean", enum: [true] }, ok: { type: "boolean" } },
  },
  InvalidCanaryRun: {
    type: "object",
    required: ["error", "problems"],
    properties: { error: { type: "string", enum: ["invalid_run"] }, problems: { type: "array", items: { type: "string" } } },
  },
  WebhookRequest: {
    type: "object",
    required: ["address", "url"],
    properties: {
      address: { type: "string", description: "A Stellar account (G…): every pact it buys or sells is sent." },
      url: { type: "string", description: "https on port 443, a public address, no credentials. Redirects are not followed." },
    },
  },
  WebhookCreated: {
    type: "object",
    required: ["id", "address", "url", "secret", "manageToken", "note"],
    properties: {
      id: { type: "string" },
      address: { type: "string" },
      url: { type: "string" },
      secret: { type: "string", description: "Signs every delivery (`Pactwright-Signature: t=…,v1=hex HMAC-SHA256(secret, \"t.body\")`). Shown only once." },
      manageToken: { type: "string", description: "Reads and deletes the subscription. Shown only once; Studio keeps only its hash." },
      note: { type: "string" },
    },
  },
  InvalidWebhook: {
    type: "object",
    required: ["error", "problems"],
    properties: { error: { type: "string", enum: ["invalid_subscription"] }, problems: { type: "array", items: { type: "string" } } },
  },
  WebhookDelivery: {
    type: "object",
    required: ["eventId", "type", "pactId", "status", "attempts"],
    properties: {
      eventId: { type: "string" },
      type: { type: "string", description: "`pact.opened`, `pact.paid`, `pact.verdict`, `pact.settled`, `pact.meter_closed`, `pact.released` or `pact.refunded`." },
      pactId: { type: "string" },
      status: { type: "string", enum: ["pending", "delivered", "failed"] },
      attempts: { type: "integer" },
      lastStatus: { type: ["integer", "null"] },
      lastError: { type: ["string", "null"] },
      nextAttemptAt: { type: ["string", "null"] },
      deliveredAt: { type: ["string", "null"] },
    },
  },
  Webhook: {
    type: "object",
    required: ["id", "address", "url", "createdAt", "active", "deliveries"],
    properties: {
      id: { type: "string" },
      address: { type: "string" },
      url: { type: "string" },
      createdAt: { type: "string" },
      active: { type: "boolean" },
      deliveries: { type: "array", description: "The last 50, newest first.", items: { $ref: "#/components/schemas/WebhookDelivery" } },
    },
  },
  WebhookPass: {
    type: "object",
    required: ["ok", "scan", "delivery"],
    properties: {
      ok: { type: "boolean" },
      scan: { type: "object", required: ["scanned", "queued"], properties: { scanned: { type: "integer" }, queued: { type: "integer" } } },
      delivery: { type: "object", required: ["attempted", "delivered", "failed"], properties: { attempted: { type: "integer" }, delivered: { type: "integer" }, failed: { type: "integer" } } },
    },
  },
  ExactPactPass: {
    type: "object",
    required: ["ok", "result"],
    properties: {
      ok: { type: "boolean" },
      result: {
        type: "object",
        required: ["read", "stored", "skipped"],
        properties: {
          read: { type: "integer" },
          stored: { type: "integer" },
          skipped: { type: "array", items: { type: "object", required: ["pactId", "reason"], properties: { pactId: { type: "string" }, reason: { type: "string" } } } },
          stoppedAt: { type: "object", required: ["cursor", "reason"], properties: { cursor: { type: "integer" }, reason: { type: "string" } } },
        },
      },
    },
  },
  KeeperRun: {
    type: "object",
    description: "What one keeper pass did.",
    required: ["ok", "report"],
    properties: {
      ok: { type: "boolean" },
      report: {
        type: "object",
        required: ["ledger", "ttl", "release"],
        properties: {
          ledger: { type: "integer", description: "The ledger the pass started at." },
          keeper: { type: ["string", "null"], description: "The account that paid the fees, or null when none is configured." },
          ttl: {
            type: "object",
            required: ["kind", "entries"],
            properties: {
              kind: { type: "string", enum: ["healthy", "extended", "skipped", "failed"] },
              entries: { type: "array", items: { type: "object", required: ["entry"], properties: { entry: { type: "string", enum: ["instance", "code"] } } } },
            },
          },
          release: {
            type: "object",
            required: ["due", "attempted", "records", "deferred"],
            properties: {
              due: { type: "integer" },
              attempted: { type: "integer" },
              deferred: { type: "integer" },
              records: {
                type: "array",
                items: {
                  type: "object",
                  required: ["pactId", "outcome"],
                  properties: {
                    pactId: { type: "string", pattern: PACT_ID },
                    outcome: { type: "string", enum: ["released", "already-closed", "not-releasable", "failed"] },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  Pact: pact,
  PactEvent: pactEvent,
  PactDetails: {
    type: "object",
    description: "A pact and its timeline.",
    required: ["pact", "events"],
    properties: { pact: pact, events: { type: "array", items: pactEvent } },
  },
  PactPage: {
    type: "object",
    description: "One page of the ledger, newest first, plus the cursor that addresses the page after it.",
    required: ["items", "nextCursor"],
    properties: {
      items: { type: "array", items: pact, description: "`limit` rows, or fewer on the last page." },
      nextCursor: { type: ["string", "null"], pattern: CURSOR, description: "Opaque keyset on `(created_at, pact_id) DESC`. Null when this is the oldest page — there is no page number to ask for, because a forward-only cursor cannot offer one." },
    },
  },
  Certificate: certificate,
  VerifyRequest: {
    type: "object",
    description: "The three things `verify_receipt` takes. `leaf` and each proof element are hex without a prefix.",
    required: ["batchId", "leaf", "proof"],
    properties: {
      batchId: { type: "integer" },
      leaf: { type: "string", pattern: PACT_ID },
      proof: { type: "array", items: { type: "string" } },
      receiptAnchorId: { type: "string", description: "Override the anchored contract; defaults to `RECEIPT_ANCHOR_ID`." },
    },
  },
  VerifyResult: {
    type: "object",
    description: "What the chain said. `verified: false` with an `error` means the read failed, not that the proof was wrong — the contract answers false rather than throwing.",
    required: ["verified"],
    properties: {
      verified: { type: "boolean" },
      error: { type: "string" },
    },
  },
  HealthReport: {
    type: "object",
    description: "Every signal, whether it passed, and what it read. `healthy: false` comes with 503 so a monitor does not have to parse the array.",
    required: ["healthy", "probes", "alerts"],
    properties: {
      healthy: { type: "boolean" },
      probes: { type: "array", items: probe },
      alerts: { type: "array", items: { type: "string" } },
      metrics: metrics,
    },
  },
  Liveness: {
    type: "object",
    description: "The process is up. Says nothing about whether its sources can be read — that is /api/ops/health.",
    required: ["status", "uptime"],
    properties: { status: { type: "string", enum: ["ok"] }, uptime: { type: "number", description: "Seconds, from `process.uptime()`." } },
  },
  SyncReport: syncReport,
  SourceFailure: sourceFailure,
  AnchorResult: anchorResult,
  BackfillReport: {
    type: "object",
    description: "Ranges read from the history source, then the normal pass that resumed from them.",
    required: ["backfillResults", "syncResults"],
    properties: {
      backfillResults: { type: "array", items: syncResult },
      syncResults: { type: "array", items: syncResult },
    },
  },
  SyncRun: {
    type: "object",
    description: "A `/api/sync` pass that ran. Every source is reported, including the ones that failed, so a partial pass is not a silent one.",
    required: ["ok", "result"],
    properties: { ok: { type: "boolean", enum: [true] }, result: syncReport },
  },
  AnchorRun: {
    type: "object",
    description: "A cron route that did its job. `result` is null when there was nothing to do.",
    required: ["ok", "result"],
    properties: { ok: { type: "boolean", enum: [true] }, result: { anyOf: [anchorResult, { type: "null" }] } },
  },
  BackfillRun: {
    type: "object",
    description: "A `/api/backfill` that closed the gaps it could, then resumed the normal pass.",
    required: ["ok", "result"],
    properties: { ok: { type: "boolean", enum: [true] }, result: { $ref: "#/components/schemas/BackfillReport" } },
  },
  CronRefusal: {
    type: "object",
    description:
      "An operator route that did not complete. `error` names the state to change: `CRON_SECRET is not configured` means nothing ran, `outsideRetention` means a source's cursor is older than the RPC keeps events for and only a backfill can move it, `noHistorySource` means backfill has nothing to read the gap from. Whatever could be read still is, and `result` reports it.",
    required: ["error"],
    properties: {
      error: { type: "string" },
      hint: { type: "string", description: "What to set, when a configuration change is the fix." },
      reason: { type: "string", description: "The history source's own refusal, from `/api/backfill`." },
      outsideRetention: { type: "array", items: sourceFailure },
      failedSources: { type: "array", items: sourceFailure },
      result: syncReport,
    },
  },
};

const pactIdParameter: Parameter = {
  name: "id",
  in: "path",
  required: true,
  description: "64 hexadecimal characters: a pact id, or a certificate's leaf.",
  schema: { type: "string", pattern: PACT_ID },
};

const paths: Record<string, Record<string, Operation>> = {
  "/api/pacts": {
    get: {
      operationId: "listPacts",
      tags: ["Pacts"],
      summary: "Page through the indexed ledger, newest first",
      description:
        "The collection the dashboards and agents need: `GET /api/pacts/{id}` answers one pact, and without this a caller that wants 'what is on chain' pays N requests for N pacts. Paging is a keyset on `(created_at, pact_id) DESC` rather than an offset, because the indexer is still appending rows above the page a caller is reading, so an offset repeats or drops a pact.",
      parameters: [
        { name: "state", in: "query", description: "Only pacts in this state. An empty value means no filter.", schema: { type: "string", enum: ["funded", "paid", "allowed", "denied", "settled", "released", "refunded"] } },
        { name: "seller", in: "query", description: "Only pacts sold by this Stellar account.", schema: { type: "string", pattern: ADDRESS } },
        { name: "limit", in: "query", description: "Rows per page, 1 to 100.", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
        { name: "cursor", in: "query", description: "A `nextCursor` from the previous page, passed unchanged.", schema: { type: "string", pattern: CURSOR } },
      ],
      responses: {
        "200": { description: "One page.", content: json({ $ref: "#/components/schemas/PactPage" }) },
        "400": { description: "A parameter was refused, and the reason names it. A cursor that does not decode is a 400 rather than an empty page, because an empty list would read as 'the chain has no more pacts' and stop a paging loop early.", content: json({ $ref: "#/components/schemas/Error" }) },
        "500": error,
      },
    },
  },
  "/api/pacts/{id}": {
    get: {
      operationId: "getPact",
      tags: ["Pacts"],
      summary: "One pact and its event timeline",
      responses: {
        "200": { description: "The pact and every event indexed for it, oldest first.", content: json({ $ref: "#/components/schemas/PactDetails" }) },
        "400": { description: "The id is not 64 hexadecimal characters.", content: json({ $ref: "#/components/schemas/Error" }) },
        "404": { description: "No pact with that id has been indexed. It may exist on chain and not be indexed yet — `GET /api/sync` reads the chain on demand.", content: json({ $ref: "#/components/schemas/Error" }) },
        "500": error,
      },
      parameters: [pactIdParameter],
    },
  },
  "/api/pacts/{id}/release": {
    post: {
      operationId: "releasePact",
      tags: ["Pacts"],
      summary: "Return a pact's escrow to its buyer, when the contract allows it",
      description:
        "The contract's `release` needs no signature: anyone may call it once a pact is denied, or its deadlines have passed (ADR-021). This route spares the caller a wallet and a fee. It simulates the call against the chain and forwards it to the sponsoring facilitator only if the simulation succeeded, so the answer never rests on Studio's index alone, and the money can only go to the buyer. No request body. Attempts are limited per client and per pact; the limits are per server instance, and the hard limit is on-chain — a pact releases once.",
      parameters: [pactIdParameter],
      responses: {
        "200": { description: "Submitted. The transaction hash is the sponsor's.", content: json({ $ref: "#/components/schemas/ReleaseSubmitted" }) },
        "400": { description: "The id is not 64 hexadecimal characters. Nothing was asked of the chain.", content: json({ $ref: "#/components/schemas/ReleaseRefusal" }) },
        "404": { description: "The contract has no pact with this id.", content: json({ $ref: "#/components/schemas/ReleaseRefusal" }) },
        "409": { description: "The contract would refuse: the pact is already closed on-chain, is not releasable yet (with the ledger it opens at, when known), or failed simulation with another contract error.", content: json({ $ref: "#/components/schemas/ReleaseRefusal" }) },
        "429": { description: "Too many attempts from this client, or a release for this pact was just tried. `Retry-After` says when.", content: json({ $ref: "#/components/schemas/ReleaseRefusal" }) },
        "502": { description: "The sponsor declined to pay, or did not answer. On no answer the pact stays locked for two minutes, because the release may have been sent.", content: json({ $ref: "#/components/schemas/ReleaseRefusal" }) },
        "503": { description: "Studio could not reach the chain to check, or has no sponsor configured — in which case `command` is the call to send yourself.", content: json({ $ref: "#/components/schemas/ReleaseRefusal" }) },
      },
    },
  },
  "/api/certificates/{id}": {
    get: {
      operationId: "getCertificate",
      tags: ["Certificates"],
      summary: "One receipt certificate, pending or anchored",
      description: "`id` is the pact id or the leaf itself. An anchored certificate carries the batch id and proof to re-run `verify_receipt` with, and `onChainVerified` from the read this response made.",
      parameters: [pactIdParameter],
      responses: {
        "200": { description: "The certificate.", content: json({ $ref: "#/components/schemas/Certificate" }) },
        "400": { description: "The id is not 64 hexadecimal characters.", content: json({ $ref: "#/components/schemas/Error" }) },
        "404": { description: "No receipt for that pact or leaf.", content: json({ $ref: "#/components/schemas/Error" }) },
        "500": error,
      },
    },
  },
  "/api/certificates/verify": {
    post: {
      operationId: "verifyCertificate",
      tags: ["Certificates"],
      summary: "Check a proof against ReceiptAnchor on the chain",
      description: "The same call the viewer makes in the browser, for a caller that wants the contract's own answer. A false result is a 200: the contract says the proof does not verify. A 500 means the request itself could not be read.",
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/VerifyRequest" }) },
      responses: {
        "200": { description: "What the contract answered.", content: json({ $ref: "#/components/schemas/VerifyResult" }) },
        "400": { description: "`batchId`, `leaf` or `proof` was missing or the wrong shape.", content: json({ $ref: "#/components/schemas/Error" }) },
        "500": error,
      },
    },
  },
  "/api/ops/health": {
    get: {
      operationId: "getHealth",
      tags: ["Ops"],
      summary: "Every monitoring signal, each measured from its own source",
      description: "Sponsor balance from the ledger entry, indexer lag and backlog from the RPC and the database, verifier error rate from the verifier's own counters. A signal whose source cannot be read is a failing probe with no value, so an outage is visible rather than green.",
      responses: {
        "200": { description: "All probes passed.", content: json({ $ref: "#/components/schemas/HealthReport" }) },
        "503": { description: "At least one probe failed, or health could not be measured at all (a deployment with no RPC or database configured).", content: json({ $ref: "#/components/schemas/HealthReport" }) },
      },
    },
  },
  "/api/ops/liveness": {
    get: {
      operationId: "getLiveness",
      tags: ["Ops"],
      summary: "The process is up",
      description: "Answers without touching the database or the chain, so a probe failure here means the app is not running rather than a source is unreachable.",
      responses: {
        "200": { description: "Running.", content: json({ $ref: "#/components/schemas/Liveness" }) },
      },
    },
  },
  "/api/sync": {
    get: {
      operationId: "runSync",
      tags: ["Internal"],
      summary: "One indexing pass over every source",
      "x-internal": true,
      description: "Internal: `studio-cron` calls this every few minutes with the `CRON_SECRET` bearer token. Not part of the public API; it writes rows and moves cursors.",
      responses: {
        "200": { description: "The pass, source by source.", content: json({ $ref: "#/components/schemas/SyncRun" }) },
        "401": { description: "The bearer token or `x-cron-secret` header did not match `CRON_SECRET`.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": { description: "Either no `CRON_SECRET` is configured, or a source's cursor is older than the RPC's retention. In the second case the other sources were still indexed and that cursor did not move; it will not fix itself, it needs `/api/backfill`.", content: json({ $ref: "#/components/schemas/CronRefusal" }) },
        "500": { description: "A source could not be read for another reason, or the pass could not run at all.", content: json({ $ref: "#/components/schemas/CronRefusal" }) },
      },
    },
  },
  "/api/anchor": {
    get: {
      operationId: "runAnchor",
      tags: ["Internal"],
      summary: "One anchoring cycle",
      "x-internal": true,
      description: "Internal: scheduled hourly by `studio-cron` with the `CRON_SECRET` bearer token. Batches pending receipts into the chain, so it signs transactions that cost money, and fails closed when `CRON_SECRET` is unset.",
      responses: {
        "200": { description: "The batch anchored, or `result: null` when there was nothing to anchor.", content: json({ $ref: "#/components/schemas/AnchorRun" }) },
        "401": { description: "Wrong secret.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": { description: "`CRON_SECRET` is not configured, so the route will not run.", content: json({ $ref: "#/components/schemas/Error" }) },
        "500": error,
      },
    },
  },
  "/api/keeper": {
    get: {
      operationId: "runKeepers",
      tags: ["Internal"],
      summary: "One keeper pass: keep the contract alive, release escrow that is due",
      "x-internal": true,
      description:
        "Internal: scheduled hourly by `studio-cron` with the `CRON_SECRET` bearer token (ADR-024). Extends the `pact` contract's instance and code TTL when less than two weeks is left (restoring them first if archived), then releases up to ten escrow pacts the chain confirms are due, through the sponsor if one is configured or with the keeper key. Pays fees, so it fails closed when `CRON_SECRET` is unset.",
      responses: {
        "200": { description: "The pass ran and nothing failed. `report` says what was extended and released.", content: json({ $ref: "#/components/schemas/KeeperRun" }) },
        "401": { description: "Wrong secret.", content: json({ $ref: "#/components/schemas/Error" }) },
        "500": { description: "The pass ran but part of it failed; `report` says which part, so the scheduler's run goes red.", content: json({ $ref: "#/components/schemas/KeeperRun" }) },
        "503": { description: "`CRON_SECRET` is not configured, or the chain could not be reached to start.", content: json({ $ref: "#/components/schemas/Error" }) },
      },
    },
  },
  "/api/ops/canary": {
    post: {
      operationId: "recordCanaryRun",
      tags: ["Internal"],
      summary: "Record one live canary pact for the status page",
      "x-internal": true,
      description:
        "Internal: `pactwright canary` posts each run here with the `CRON_SECRET` bearer token. Studio keeps the run for `/status` and records its pass or failure as the `canary` signal. Fails closed when `CRON_SECRET` is unset.",
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/CanaryRun" }) },
      responses: {
        "201": { description: "Recorded.", content: json({ $ref: "#/components/schemas/CanaryRecorded" }) },
        "400": { description: "The run is malformed or contradicts itself; `problems` lists each.", content: json({ $ref: "#/components/schemas/InvalidCanaryRun" }) },
        "401": { description: "Wrong secret.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": { description: "`CRON_SECRET` is not configured, or the database did not answer.", content: json({ $ref: "#/components/schemas/Error" }) },
      },
    },
  },
  "/api/webhooks": {
    post: {
      operationId: "createWebhook",
      tags: ["Webhooks"],
      summary: "Get a signed POST for every state change of an address's pacts",
      description:
        "Anyone may subscribe to any address: the events are already public. Only events after the subscription are sent. Each delivery is a JSON body signed with `Pactwright-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, \"<t>.<body>\")>`; reject one older than five minutes. A failed delivery is retried after 1, 5, 30, 120 and 720 minutes, then marked failed. At most five webhooks per address, and ten subscriptions an hour from one client.",
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/WebhookRequest" }) },
      responses: {
        "201": { description: "Subscribed. Keep `secret` and `manageToken`: they are not shown again.", content: json({ $ref: "#/components/schemas/WebhookCreated" }) },
        "400": { description: "The address or URL is refused; `problems` says why.", content: json({ $ref: "#/components/schemas/InvalidWebhook" }) },
        "409": { description: "The address already has five webhooks.", content: json({ $ref: "#/components/schemas/InvalidWebhook" }) },
        "429": { description: "Too many subscriptions from this client; `Retry-After` says when to try again.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": { description: "The database did not answer.", content: json({ $ref: "#/components/schemas/Error" }) },
      },
    },
  },
  "/api/webhooks/{id}": {
    get: {
      operationId: "getWebhook",
      tags: ["Webhooks"],
      summary: "A webhook and its delivery log",
      description: "Needs the manage token as a Bearer token. A wrong id and a wrong token get the same 404.",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        "200": { description: "The subscription and its last 50 deliveries.", content: json({ $ref: "#/components/schemas/Webhook" }) },
        "401": { description: "No Bearer token.", content: json({ $ref: "#/components/schemas/Error" }) },
        "404": { description: "No webhook with this id and token.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": { description: "The database did not answer.", content: json({ $ref: "#/components/schemas/Error" }) },
      },
    },
    delete: {
      operationId: "deleteWebhook",
      tags: ["Webhooks"],
      summary: "Stop a webhook",
      description: "Needs the manage token. Pending deliveries are dropped; the log of past ones is kept.",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: {
        "200": { description: "Stopped.", content: json({ type: "object", required: ["deleted"], properties: { deleted: { type: "boolean", enum: [true] } } }) },
        "401": { description: "No Bearer token.", content: json({ $ref: "#/components/schemas/Error" }) },
        "404": { description: "No active webhook with this id and token.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": { description: "The database did not answer.", content: json({ $ref: "#/components/schemas/Error" }) },
      },
    },
  },
  "/api/webhooks/deliver": {
    get: {
      operationId: "runWebhookPass",
      tags: ["Internal"],
      summary: "Queue newly indexed events and send the deliveries that are due",
      "x-internal": true,
      description: "Internal: called by `studio-cron` after each sync, with the `CRON_SECRET` bearer token. Sends at most 50 deliveries a pass through the same pinned, public-addresses-only client the doctor uses.",
      responses: {
        "200": { description: "What was queued and sent.", content: json({ $ref: "#/components/schemas/WebhookPass" }) },
        "401": { description: "Wrong secret.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": { description: "`CRON_SECRET` is not configured, or the database did not answer.", content: json({ $ref: "#/components/schemas/Error" }) },
      },
    },
  },
  "/api/exact-pacts": {
    get: {
      operationId: "runExactPactPass",
      tags: ["Internal"],
      summary: "Index exact-refund pacts from the facilitator's record, checking each one",
      "x-internal": true,
      description:
        "Internal: called by `studio-cron` after each sync, with the `CRON_SECRET` bearer token (ADR-026). Reads the facilitator's `GET /pactwright/exact-pacts` after its cursor and stores a pact only when Studio's own pact id matches and Horizon confirms a USDC transfer of exactly the cap from buyer to seller. A record that fails a check is skipped and listed.",
      responses: {
        "200": { description: "The pass ran to the end of the record.", content: json({ $ref: "#/components/schemas/ExactPactPass" }) },
        "401": { description: "Wrong secret.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": {
          description: "Not configured (`FACILITATOR_URL`), the database did not answer, or a source could not be read: then `error` is why and `result` is the pass up to that point, which is kept.",
          content: json({ $ref: "#/components/schemas/Error" }),
        },
      },
    },
  },
  "/api/backfill": {
    get: {
      operationId: "runBackfill",
      tags: ["Internal"],
      summary: "Close an indexing gap from a history source, then resume the pass",
      "x-internal": true,
      description: "Internal: the recovery path for a 503 from `/api/sync`. Needs `HISTORY_RPC_URL` (an archival RPC) or `HISTORY_SOURCE_URL`, and the same `CRON_SECRET` as `/api/sync`.",
      responses: {
        "200": { description: "The ranges read from history, then the pass that resumed from them.", content: json({ $ref: "#/components/schemas/BackfillRun" }) },
        "401": { description: "Wrong secret.", content: json({ $ref: "#/components/schemas/Error" }) },
        "503": { description: "No `CRON_SECRET`, no history source configured (`noHistorySource`, and no retry of this route will change that), or a source that still cannot be read after the backfill (`outsideRetention`).", content: json({ $ref: "#/components/schemas/CronRefusal" }) },
        "500": { description: "The backfill could not run; `reason` is the history source's own refusal.", content: json({ $ref: "#/components/schemas/CronRefusal" }) },
      },
    },
  },
};

export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Pactwright Studio HTTP API",
    version: "1.0.0",
    description:
      "The public record of purchases made by AI agents on Stellar, as Studio indexes it. Reads answer from the database the indexer writes, never from the chain directly — except `POST /api/certificates/verify`, which asks the ReceiptAnchor contract, and `POST /api/pacts/{id}/release`, which asks the pact contract and is the one public route that causes a transaction (sent and paid for by the sponsoring facilitator, never signed by Studio). Routes marked internal are Studio's own operations endpoints behind `CRON_SECRET` and are not part of this contract.",
    license: { name: "MIT", url: "https://github.com/Pactwright/Pactwright-studio/blob/main/LICENSE" },
  },
  servers: [
    { url: "https://pactwright-studio.vercel.app", description: "Testnet deployment." },
    { url: "http://localhost:3000", description: "Local development." },
  ],
  tags: [
    { name: "Pacts", description: "What was bought, and where the money went." },
    { name: "Certificates", description: "Receipts and their on-chain proofs." },
    { name: "Ops", description: "Monitoring probes." },
    { name: "Webhooks", description: "Signed POSTs for every state change of the pacts an address buys or sells." },
    { name: "Internal", description: "Cron and operator routes behind `CRON_SECRET`. Documented so the shapes are not folklore; not a public contract." },
  ],
  paths,
  components: { schemas },
} as const;

/** Look up a documented operation by the route file it belongs to, e.g. `app/api/pacts/[id]/route.ts`. */
export function operationFor(method: string, path: string): Operation | undefined {
  return paths[path]?.[method.toLowerCase()];
}

/** The declared response schema for a status, or the one for `default`. */
export function responseSchema(method: string, path: string, status: number): Schema | undefined {
  const operation = operationFor(method, path);
  if (!operation) return undefined;
  const response = operation.responses[String(status)] ?? operation.responses.default;
  return response?.content?.["application/json"]?.schema;
}

/** Every documented path, and the methods documented for it. */
export function documentedOperations(): { path: string; method: string; operation: Operation }[] {
  return Object.entries(paths).flatMap(([path, byMethod]) =>
    Object.entries(byMethod).map(([method, operation]) => ({ path, method: method.toUpperCase(), operation }))
  );
}

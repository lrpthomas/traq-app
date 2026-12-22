#!/usr/bin/env node
/**
 * TRAQ bulk assessment filler + CanopyGIS mirror driver.
 *
 * WHAT
 *   Generates N valid TRAQ assessments (schema-accurate, enum-safe), writes them to the
 *   TRAQ Supabase project, then optionally pushes each through the CanopyGIS `traq-mirror`
 *   edge function so the points land on the map.
 *
 * WHY
 *   The UI is one-form-at-a-time and its signup requires an email round-trip. For seeding,
 *   load-testing, or proving the mirror bridge end-to-end, that is far too slow. This does
 *   the same thing the app does, over the same public APIs, at whatever volume you want.
 *
 * HOW
 *   node scripts/2026-08-15_bulk-fill-assessments.mjs --count 5 --mirror
 *
 *   Required env:
 *     TRAQ_URL           https://kxjsvpqwdhmmczslbtgq.supabase.co
 *     TRAQ_SERVICE_KEY   service_role key (Supabase dashboard -> Settings -> API)
 *     TRAQ_EMAIL         dev account email. MUST already exist as a CanopyGIS profile
 *                        email or the mirror answers 403 not_linked (e.g. dev-crta@lrpdm.com)
 *     TRAQ_PASSWORD      password for that dev account (created if the user does not exist)
 *   Optional env:
 *     MIRROR_URL         defaults to the CanopyGIS traq-mirror function
 *
 *   Flags: --count N (default 1) --mirror --dry-run --lat --lng
 *
 * NOTE ON THE SERVICE KEY
 *   It is used only to (a) create/confirm the dev user and (b) insert rows. The mirror call
 *   deliberately uses the DEV USER'S OWN JWT, because traq-mirror verifies the caller's TRAQ
 *   token against TRAQ's Supabase project and bridges identity by verified email. Sending the
 *   service key there would not work and would not test the real path.
 */

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return !next || next.startsWith("--") ? true : next;
};

const URL_BASE =
  process.env.TRAQ_URL || "https://kxjsvpqwdhmmczslbtgq.supabase.co";
const SERVICE_KEY = process.env.TRAQ_SERVICE_KEY;
const EMAIL = process.env.TRAQ_EMAIL;
const PASSWORD = process.env.TRAQ_PASSWORD;
const MIRROR_URL =
  process.env.MIRROR_URL ||
  "https://hwunoknghoygddzzysxi.supabase.co/functions/v1/traq-mirror";

// arg() yields boolean true for a flag with an empty value, and parseInt(true) is NaN.
// An unguarded NaN COUNT skips the loop and still reports success, so coerce here.
const num = (v, fallback) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

const DO_MIRROR = arg("mirror", false) === true;
const DRY_RUN = arg("dry-run", false) === true;
const COUNT = Math.max(0, Math.trunc(num(arg("count", "1"), 1)));
// Default centre: Las Vegas, matching the CanopyGIS sample area. Override per run.
const LAT0 = num(arg("lat", "36.1699"), 36.1699);
const LNG0 = num(arg("lng", "-115.1398"), -115.1398);

// Dry run writes nothing and calls nothing, so it must not demand credentials —
// the launcher's dry-run checkbox deliberately collects none.
if (!DRY_RUN && (!SERVICE_KEY || !EMAIL || !PASSWORD)) {
  const project = new URL(URL_BASE).hostname.split(".")[0];
  console.error(
    "Missing env. Required: TRAQ_SERVICE_KEY, TRAQ_EMAIL, TRAQ_PASSWORD.\n" +
      "Get the service_role key at:\n" +
      `  https://supabase.com/dashboard/project/${project}/settings/api`
  );
  process.exit(1);
}

// ---- schema-accurate enum values (pulled from pg_enum on 2026-08-15) -------------------
const RISK_RATING = ["low", "moderate", "high", "extreme"];
const RESIDUAL_RISK = ["none", "low", "moderate", "high", "extreme"];
const LIKELIHOOD_FAILURE = ["improbable", "possible", "probable", "imminent"];
const LIKELIHOOD_IMPACT = ["very-low", "low", "medium", "high"];
const FAILURE_AND_IMPACT = ["unlikely", "somewhat", "likely", "very-likely"];
const CONSEQUENCES = ["negligible", "minor", "significant", "severe"];
const TREE_PART = ["branches", "trunk", "root-collar", "roots", "soil"];
const VIGOR = ["low", "normal", "high"];
const WIND_EXPOSURE = ["protected", "partial", "full"];
const CROWN_SIZE = ["small", "medium", "large"];
const CROWN_DENSITY = ["sparse", "normal", "dense"];

const SPECIES = [
  "Quercus virginiana",
  "Platanus racemosa",
  "Pinus halepensis",
  "Prosopis glandulosa",
  "Fraxinus velutina",
  "Ulmus parvifolia",
  "Washingtonia filifera",
  "Acer saccharinum",
];
const pick = (a, i) => a[i % a.length];
const jitter = (base, i, spread = 0.02) =>
  base + (((i * 37) % 100) / 100) * spread - spread / 2;

async function api(
  path,
  { method = "GET", token, body, headers = {}, prefer } = {}
) {
  const res = await fetch(`${URL_BASE}${path}`, {
    method,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${token || SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, ok: res.ok, json, text };
}

/** Create the dev user pre-confirmed, or reuse it if it already exists. Idempotent. */
async function ensureUser() {
  const created = await api("/auth/v1/admin/users", {
    method: "POST",
    body: { email: EMAIL, password: PASSWORD, email_confirm: true },
  });
  if (created.ok) {
    console.log(`  user created (pre-confirmed): ${EMAIL}`);
    return created.json.id;
  }
  const msg = created.json?.msg || created.text;
  if (created.status === 422 || /already/i.test(msg)) {
    const found = await api(
      `/auth/v1/admin/users?filter=${encodeURIComponent(EMAIL)}`
    );
    const u = (found.json?.users || []).find(
      (x) => x.email?.toLowerCase() === EMAIL.toLowerCase()
    );
    if (u) {
      console.log(`  user already exists: ${EMAIL}`);
      return u.id;
    }
  }
  throw new Error(`could not create/find user (${created.status}): ${msg}`);
}

async function signIn() {
  const r = await api("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: { email: EMAIL, password: PASSWORD },
  });
  if (!r.ok)
    throw new Error(`sign-in failed (${r.status}): ${r.json?.msg || r.text}`);
  return r.json.access_token;
}

/** Set the dev user's password to the one supplied. Admin API; service key required. */
async function resetPassword(userId) {
  const r = await api(`/auth/v1/admin/users/${userId}`, {
    method: "PUT",
    body: { password: PASSWORD, email_confirm: true },
  });
  if (!r.ok) {
    throw new Error(
      `password reset failed (${r.status}): ${r.json?.msg || r.text}`
    );
  }
}

/** public.users is the app-side profile row; harmless if a trigger already made it. */
async function ensureProfileRow(userId) {
  await api("/rest/v1/users", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: [{ id: userId, email: EMAIL, display_name: "Dev Bulk Filler" }],
  });
}

function buildAssessment(userId, i) {
  const risk = pick(RISK_RATING, i);
  const today = new Date().toISOString().slice(0, 10);
  return {
    user_id: userId,
    status: "complete",
    data_status: "final",
    // --- required columns ---
    header_client: `Bulk Fill Client ${i + 1}`,
    header_date: today,
    header_address: `${1000 + i} S Rancho Dr, Las Vegas, NV`,
    header_assessors: "Dev Bulk Filler",
    // --- identification ---
    header_tree_no: `BF-${String(i + 1).padStart(4, "0")}`,
    header_tree_species: pick(SPECIES, i),
    header_dbh: `${18 + (i % 25)} in`,
    header_height: `${30 + (i % 40)} ft`,
    header_crown_spread: `${20 + (i % 30)} ft`,
    header_time_frame: "1 year",
    // --- geo: what the mirror turns into a map point ---
    gps_latitude: Number(jitter(LAT0, i).toFixed(6)),
    gps_longitude: Number(jitter(LNG0, i * 3).toFixed(6)),
    gps_accuracy: 4 + (i % 7),
    gps_timestamp: new Date().toISOString(),
    gps_address: `${1000 + i} S Rancho Dr, Las Vegas, NV`,
    // --- condition ---
    health_vigor: pick(VIGOR, i),
    load_wind_exposure: pick(WIND_EXPOSURE, i),
    load_relative_crown_size: pick(CROWN_SIZE, i),
    load_crown_density: pick(CROWN_DENSITY, i),
    crown_lcr_percent: 45 + (i % 40),
    crown_dead_twigs_present: i % 3 === 0,
    trunk_lean_present: i % 4 === 0,
    trunk_lean_degrees: i % 4 === 0 ? 5 + (i % 15) : null,
    roots_collar_buried: i % 5 === 0,
    // --- the ratings the mirror colours the map by ---
    overall_tree_risk_rating: risk,
    overall_residual_risk: pick(RESIDUAL_RISK, i + 1),
    recommended_inspection_interval: "12 months",
    advanced_assessment_needed: risk === "extreme" || risk === "high",
    notes: `Generated by bulk filler #${i + 1} on ${today}.`,
  };
}

function buildRiskRow(assessmentId, i) {
  return {
    assessment_id: assessmentId,
    target: pick(
      ["Pedestrians on walkway", "Parked vehicles", "Residence", "Roadway"],
      i
    ),
    tree_part: pick(TREE_PART, i),
    conditions_of_concern: pick(
      [
        "Codominant stems with included bark",
        "Deadwood in upper crown",
        "Root plate lifting",
        "Trunk cavity",
      ],
      i
    ),
    likelihood_failure: pick(LIKELIHOOD_FAILURE, i),
    likelihood_impact: pick(LIKELIHOOD_IMPACT, i),
    failure_and_impact: pick(FAILURE_AND_IMPACT, i),
    consequences: pick(CONSEQUENCES, i),
    risk_rating: pick(RISK_RATING, i),
    sort_order: 0,
  };
}

/** Mirror payload shape per supabase/functions/_shared/traq-field-map.ts (MirrorPayload). */
function buildMirrorPayload(a, assessmentId) {
  return {
    assessmentId,
    client: a.header_client,
    dateOfAssessment: a.header_date,
    species: a.header_tree_species,
    treeNumber: a.header_tree_no,
    overallRiskRating: a.overall_tree_risk_rating,
    residualRisk: a.overall_residual_risk,
    assessor: a.header_assessors,
    mitigationRequired: a.advanced_assessment_needed,
    notes: a.notes,
    address: a.header_address,
    gps: {
      lat: a.gps_latitude,
      lng: a.gps_longitude,
      accuracy: a.gps_accuracy,
    },
  };
}

async function main() {
  console.log(`TRAQ bulk fill -> ${URL_BASE}`);
  console.log(
    `  count=${COUNT} mirror=${DO_MIRROR} dryRun=${DRY_RUN} centre=${LAT0},${LNG0}\n`
  );

  if (DRY_RUN) {
    console.log(
      JSON.stringify(
        buildAssessment("00000000-0000-0000-0000-000000000000", 0),
        null,
        2
      )
    );
    console.log("\n(dry run — nothing written)");
    return;
  }

  const userId = await ensureUser();

  // Self-heal the forgotten-dev-password case. The password is bcrypt-hashed and
  // unrecoverable, so a mismatch would otherwise hard-block every future run and
  // force a manual dashboard reset. This is a dev account and you already hold the
  // service key, so treat whatever you typed as the new truth.
  let token;
  try {
    token = await signIn();
  } catch (e) {
    if (!/invalid login credentials/i.test(e.message)) throw e;
    console.log(
      "  password did not match the existing user — resetting it to the one you entered"
    );
    await resetPassword(userId);
    token = await signIn();
  }

  await ensureProfileRow(userId);
  console.log(`  signed in, user_id=${userId}\n`);

  const results = [];
  for (let i = 0; i < COUNT; i++) {
    const a = buildAssessment(userId, i);
    const ins = await api("/rest/v1/assessments", {
      method: "POST",
      prefer: "return=representation",
      body: [a],
    });
    if (!ins.ok) {
      console.log(
        `  [${i + 1}/${COUNT}] insert FAILED (${ins.status}): ${ins.text.slice(
          0,
          200
        )}`
      );
      results.push({ i, insert: `fail ${ins.status}` });
      continue;
    }
    const id = ins.json[0].id;
    await api("/rest/v1/assessment_risk_rows", {
      method: "POST",
      prefer: "return=minimal",
      body: [buildRiskRow(id, i)],
    });

    let mirrorStatus = "skipped";
    if (DO_MIRROR) {
      const m = await fetch(MIRROR_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildMirrorPayload(a, id)),
      });
      const mt = await m.text();
      let mj = null;
      try {
        mj = JSON.parse(mt);
      } catch {
        /* non-JSON */
      }
      mirrorStatus = `${m.status} ${mj?.status || mj?.error || ""}`.trim();
    }
    console.log(
      `  [${i + 1}/${COUNT}] ${a.header_tree_no} risk=${
        a.overall_tree_risk_rating
      } -> ${id}  mirror: ${mirrorStatus}`
    );
    results.push({
      i,
      id,
      risk: a.overall_tree_risk_rating,
      mirror: mirrorStatus,
    });
  }

  const mirrored = results.filter((r) => /^20\d/.test(String(r.mirror))).length;
  console.log(
    `\nDone. inserted=${results.filter((r) => r.id).length}/${COUNT}` +
      (DO_MIRROR ? `  mirrored=${mirrored}/${COUNT}` : "")
  );
  if (DO_MIRROR && mirrored < COUNT) {
    console.log(
      "Mirror statuses that are not 2xx are meaningful:\n" +
        "  401 unauthorized   -> token rejected by TRAQ auth\n" +
        "  403 not_linked     -> TRAQ_EMAIL has no matching CanopyGIS profile email\n" +
        "  503 not_configured -> TRAQ_SUPABASE_* secrets unset on the CanopyGIS function\n" +
        "  409                -> assessment already linked to another user (idempotency key)"
    );
  }
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  if (/invalid api key/i.test(e.message)) {
    const project = new URL(URL_BASE).hostname.split(".")[0];
    console.error(
      "\nThat is the wrong key. You need the SECRET / service_role key — not the\n" +
        "publishable/anon key, not the project URL, not a Data API page value.\n" +
        `  https://supabase.com/dashboard/project/${project}/settings/api-keys\n` +
        "Look for `service_role` (a long eyJ... JWT) or a `sb_secret_...` key.\n" +
        "The publishable key starts with `sb_publishable_` and will NOT work here."
    );
  }
  // process.exit() mid-flight aborts pending libuv handles, which on Windows surfaces
  // as `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` and a 0xC0000409 exit
  // code — noise that buries the real error above. Set the code and let node drain.
  process.exitCode = 1;
});

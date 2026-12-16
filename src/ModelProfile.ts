/**
 * ModelProfile — per-model runtime facts for cost/context analytics.
 *
 * P0-2 (CA-01/02/03, F-02/F-11): pricing, context-window size, and the usage
 * JSONL field shape are properties of the MODEL, not of the analytics layer.
 * Selecting `EVOKORE_MODEL_PROFILE=deepseek-local` tells
 * `session_context_health` to stop reporting USD fiction (~$0 local), to
 * measure context pressure against the model's real window, and to parse
 * OpenAI-compat usage fields (`prompt_cache_hit_tokens`,
 * `prompt_cache_miss_tokens`/`prompt_tokens`, `completion_tokens`) emitted by
 * local OpenAI-compatible endpoints (vLLM-style) under omp/pi/hermes.
 *
 * The default profile (`sonnet`) reproduces the prior constants and compact
 * thresholds exactly (200k window, Anthropic fields, Sonnet USD pricing,
 * 20/30/40% thresholds), so existing session-analytics tests stay green
 * without any configuration. (Output shape is additive: three headline
 * context-pressure fields and window-relative compact reasons are new.)
 */

export interface ModelPricing {
  /** USD per 1M tokens for each usage channel. */
  cacheReadPerMtok: number;
  cacheCreatePerMtok: number;
  inputPerMtok: number;
  outputPerMtok: number;
}

export interface ModelProfile {
  /** Model context window in tokens — drives compact thresholds + fill %. */
  contextWindowTokens: number;
  /** Which usage-field mapping to apply when parsing session JSONL. */
  usageFieldShape: "anthropic" | "openai";
  /** USD pricing, or null when USD reporting is disabled (self-host, ~$0). */
  pricing: ModelPricing | null;
}

const PROFILES: Record<string, ModelProfile> = {
  sonnet: {
    contextWindowTokens: 200_000,
    usageFieldShape: "anthropic",
    pricing: {
      cacheReadPerMtok: 0.3,
      cacheCreatePerMtok: 3.75,
      inputPerMtok: 3.0,
      outputPerMtok: 15.0,
    },
  },
  "deepseek-local": {
    // Default window for local v4 Flash model serving. Operators
    // serving a different context length MUST set EVOKORE_CONTEXT_WINDOW to
    // the model's real window.
    contextWindowTokens: 128_000,
    usageFieldShape: "openai",
    pricing: null, // $0 local self-host — USD fields are fiction here
  },
};

/**
 * Resolve the active model profile from `EVOKORE_MODEL_PROFILE`
 * (default: `sonnet` — reproduces the prior constants and thresholds). Unknown
 * profile names fall back to `sonnet` so a typo cannot silently change cost
 * semantics. `EVOKORE_CONTEXT_WINDOW` overrides the window for any profile
 * (e.g. a custom DeepSeek deployment with a different context length).
 */
/** Normalize profile names: case-fold, underscores → hyphens, known aliases. */
const PROFILE_ALIASES: Record<string, string> = {
  sonnet: "sonnet",
  "deepseek-local": "deepseek-local",
  deepseek: "deepseek-local",
  "deepseek-local-flash": "deepseek-local",
  local: "deepseek-local",
};

export function resolveModelProfile(
  env: NodeJS.ProcessEnv = process.env
): ModelProfile {
  const raw = env.EVOKORE_MODEL_PROFILE || "sonnet";
  const normalized = String(raw).trim().toLowerCase().replace(/_/g, "-");
  const key = PROFILE_ALIASES[normalized] ?? (PROFILES[normalized] ? normalized : null);

  let base: ModelProfile;
  if (key && PROFILES[key]) {
    base = PROFILES[key];
  } else {
    // ARCH-AEP H6: never silently apply Sonnet USD + Anthropic fields when
    // the operator intended a local profile. Strict mode throws; otherwise
    // warn loudly and still fall back so existing tests keep working.
    const msg =
      `[EVOKORE] Unknown EVOKORE_MODEL_PROFILE='${raw}' ` +
      `(normalized '${normalized}'). Known: ${Object.keys(PROFILES).join(", ")} ` +
      `+ aliases ${Object.keys(PROFILE_ALIASES).filter((k) => !PROFILES[k]).join(", ")}. ` +
      `Falling back to 'sonnet' (USD pricing enabled).`;
    if (env.EVOKORE_MODEL_PROFILE_STRICT === "true") {
      throw new Error(msg);
    }
    if (typeof console !== "undefined" && console.error) {
      console.error(msg);
    }
    base = PROFILES.sonnet;
  }

  const windowOverride = Number(env.EVOKORE_CONTEXT_WINDOW);
  const contextWindowTokens =
    Number.isFinite(windowOverride) && windowOverride > 0
      ? Math.floor(windowOverride)
      : base.contextWindowTokens;
  return { ...base, contextWindowTokens };
}

/**
 * Compact-threshold percentages of the context window. Defaults reproduce the
 * legacy absolute thresholds (40/60/80K on a 200K window = 20/30/40%).
 */
export interface CompactPcts {
  strong: number;
  recommended: number;
  consider: number;
}

export function resolveCompactPcts(
  env: NodeJS.ProcessEnv = process.env
): CompactPcts {
  const pct = (key: string, dflt: number): number => {
    const v = Number(env[key]);
    return Number.isFinite(v) && v >= 0 && v <= 100 ? v : dflt;
  };
  return {
    strong: pct("EVOKORE_COMPACT_STRONG_PCT", 40),
    recommended: pct("EVOKORE_COMPACT_RECOMMENDED_PCT", 30),
    consider: pct("EVOKORE_COMPACT_CONSIDER_PCT", 20),
  };
}

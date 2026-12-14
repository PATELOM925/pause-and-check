const EXPLAIN_TIMEOUT_MS = 35000;

export async function explainWithLocalAI(result, options = {}) {
  if (!result || typeof result !== "object") return null;
  try {
    const signs = Array.isArray(result.signs) ? result.signs : [];
    const res = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: typeof result.originalText === "string" ? result.originalText : "",
        lang: result.lang ?? "en",
        allowWeb: options.lookupOnline === true,
        signs: signs.map((s) => s.id),
        system1: {
          signs: signs.map((s) => ({ id: s.id, evidence: s.evidence })),
          scamScore: result.system1?.score ?? null,
          rulesLevel: result.level,
          claimsToBe: result.claimsToBe ?? "unknown",
        },
      }),
      signal: AbortSignal.timeout(EXPLAIN_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return {
      extraSigns: Array.isArray(data.extraSigns) ? data.extraSigns : [],
      level: data.level === "careful" || data.level === "stop" ? data.level : null,
      reasoning: typeof data.reasoning === "string" ? data.reasoning : null,
      suggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
      model: typeof data.model === "string" ? data.model : null,
      verifiedSources: Array.isArray(data.verifiedSources) ? data.verifiedSources : [],
      ragHits: Array.isArray(data.rag?.hits) ? data.rag.hits : [],
    };
  } catch {
    return null;
  }
}

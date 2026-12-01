const FALLBACK = [
  'Review the key terms and definitions.',
  'Explain one concept aloud without notes.',
  'Complete a few practice questions and check the answers.',
];

function validateSuggestions(payload) {
  const data = Array.isArray(payload)
    ? payload
    : payload?.suggestions;
  if (!Array.isArray(data) || data.length < 1 || data.length > 5) return null;
  const suggestions = data
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length >= 3 && item.length <= 300)
    .slice(0, 5);
  return suggestions.length >= 1 ? suggestions : null;
}

async function generateStudySuggestions({ topic, goal }, client, options = {}) {
  const key = process.env.GEMINI_API_KEY || '';
  if (!key) return { suggestions: [...FALLBACK], source: 'fallback', fallback: true };

  const model = process.env.MODEL_NAME || 'gemini-3.5-flash-lite';
  const timeoutMs = Number(options.timeoutMs || 5000);
  const timeout = options.timeout || ((ms) => AbortSignal.timeout(ms));
  try {
    const provider = client || globalThis.fetch;
    if (typeof provider !== 'function') throw new Error('Model client unavailable.');
    const prompt = `Return a JSON object with a "suggestions" array of 3 short study suggestions. Topic: ${String(topic || 'general review').slice(0, 200)}. Goal: ${String(goal || 'prepare for the next session').slice(0, 200)}.`;
    const response = await provider(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        signal: timeout(timeoutMs),
      },
    );
    if (!response || !response.ok) {
      return { suggestions: [...FALLBACK], source: 'fallback', fallback: true };
    }
    const body = await response.json();
    const text = body?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== 'string') throw new Error('Malformed model output.');
    const jsonText = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const suggestions = validateSuggestions(JSON.parse(jsonText));
    if (!suggestions) throw new Error('Unusable model output.');
    return { suggestions, source: 'model', fallback: false };
  } catch {
    return { suggestions: [...FALLBACK], source: 'fallback', fallback: true };
  }
}

module.exports = { generateStudySuggestions, validateSuggestions, FALLBACK };

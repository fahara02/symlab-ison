/** Word error rate with light normalization; character error rate as a cross-check. */
export function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---- ITN-tolerant scoring -------------------------------------------------
// References spell numbers out ("twenty-three point five"); several ASR providers
// emit digits ("23.5"). Raw WER penalizes that format choice even when the audio
// was heard correctly. itnNormalize converts digits to British-style words on both
// sides so werItn measures acoustic accuracy, not inverse-text-normalization style.

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function numberToWords(n) {
  if (!Number.isFinite(n) || n < 0 || n > 999999999) return String(n);
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " and " + numberToWords(n % 100) : "");
  if (n < 1000000) return numberToWords(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? (n % 1000 < 100 ? " and " : " ") + numberToWords(n % 1000) : "");
  return numberToWords(Math.floor(n / 1000000)) + " million" + (n % 1000000 ? " " + numberToWords(n % 1000000) : "");
}

export function itnNormalize(text) {
  let t = text.toLowerCase().replace(/[’‘]/g, "'");
  t = t.replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => numberToWords(+h) + " " + (m === "00" ? "hundred" : numberToWords(+m)));
  t = t.replace(/\b(\d+)\.(\d+)\b/g, (_, i, d) => numberToWords(+i) + " point " + [...d].map(c => ONES[+c]).join(" "));
  t = t.replace(/\b\d+\b/g, s => numberToWords(+s));
  t = t.replace(/[^\p{L}\p{N}'\s]/gu, " ").replace(/\s+/g, " ").trim();
  return t.replace(/\bkilometres\b/g, "kilometers").replace(/\bkm\b/g, "kilometers");
}

function levenshtein(a, b) {
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

export function wer(reference, hypothesis) {
  const ref = normalize(reference).split(" ").filter(Boolean);
  const hyp = normalize(hypothesis).split(" ").filter(Boolean);
  if (!ref.length) return hyp.length ? 1 : 0;
  return levenshtein(ref, hyp) / ref.length;
}

export function cer(reference, hypothesis) {
  const ref = [...normalize(reference).replace(/ /g, "")];
  const hyp = [...normalize(hypothesis).replace(/ /g, "")];
  if (!ref.length) return hyp.length ? 1 : 0;
  return levenshtein(ref, hyp) / ref.length;
}

export function werItn(reference, hypothesis) {
  const ref = itnNormalize(reference).split(" ").filter(Boolean);
  const hyp = itnNormalize(hypothesis).split(" ").filter(Boolean);
  if (!ref.length) return hyp.length ? 1 : 0;
  return levenshtein(ref, hyp) / ref.length;
}

export function cerItn(reference, hypothesis) {
  const ref = [...itnNormalize(reference).replace(/ /g, "")];
  const hyp = [...itnNormalize(hypothesis).replace(/ /g, "")];
  if (!ref.length) return hyp.length ? 1 : 0;
  return levenshtein(ref, hyp) / ref.length;
}

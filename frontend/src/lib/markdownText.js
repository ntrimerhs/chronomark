/* Currency, not LaTeX.

   Answers are rendered with remark-math, which treats any `$...$` pair as inline
   maths. A financial answer says "$75 average spend gives $3,375 per sitting",
   and those two currency signs read as one maths span -- the amounts collapse
   into italic nonsense ("75averagespendgives3,375"). The document set here is
   hotels, valuations and lectures, so currency is far more common than LaTeX.

   But `$1$` is not money: it is how a proof names a node, and escaping every
   dollar that happens to sit next to a digit painted literal `$1$` through a
   graph-theory answer. So a span is money only when it actually reads like an
   amount:

     - it starts with a digit, and
     - it carries words ("75 average spend gives"), a thousands group
       ("3,375"), or two decimals ("2.50").

   Everything else is left for remark-math, and an escaped `\$` renders as a
   literal dollar sign. */

const SPAN_RE = /\$([^$\n]+)\$/g;
const STARTS_WITH_DIGIT_RE = /^\d/;
const HAS_LETTER_RE = /[A-Za-zΑ-Ωα-ω]/;
const THOUSANDS_RE = /^\d{1,3}(,\d{3})+/;
const CENTS_RE = /^\d+\.\d{2}(?![\d])/;
// An expression, not a sentence: a real maths span is almost always carrying one
// of these, and a price is not. `$2n+1$` stays maths even though it has letters.
const MATH_OPERATOR_RE = /[=+*^_{}\\]/;

export function looksLikeMoney(span) {
  const text = String(span ?? '');
  if (!STARTS_WITH_DIGIT_RE.test(text)) return false;
  if (MATH_OPERATOR_RE.test(text)) return false;
  if (HAS_LETTER_RE.test(text)) return true;
  return THOUSANDS_RE.test(text) || CENTS_RE.test(text);
}

export function protectCurrency(text) {
  const source = typeof text === 'string' ? text : String(text ?? '');
  return source.replace(SPAN_RE, (whole, span) =>
    looksLikeMoney(span) ? `\\$${span}\\$` : whole,
  );
}

export default protectCurrency;

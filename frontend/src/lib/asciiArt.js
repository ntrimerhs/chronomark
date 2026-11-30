/* Is this fenced block a drawing made of characters?

   The prompt asks for a `dot` block, and the answer normally arrives that way.
   When it does not, the block is a tree drawn with pipes and slashes, and the
   reader asked for a picture. This decides whether to hand the block to the
   redraw endpoint, and it is deliberately conservative: a wrong guess sends real
   code to be redrawn, which costs a call and loses a snippet. */

const GLYPH_RE = /[|/\\└├┌┐┘┬┴┼│─]/
const CODE_RE = /[;{}<>=]|\bdef \b|\bfunction\b|\breturn\b|\bimport\b|=>|\bclass\b/

export function looksLikeAsciiArt(source) {
  const text = String(source ?? '')
  const lines = text.split('\n').filter((line) => line.trim())
  if (lines.length < 3 || lines.length > 60) return false
  if (CODE_RE.test(text)) return false
  const branchy = lines.filter((line) => GLYPH_RE.test(line)).length
  if (branchy < 2) return false
  const short = lines.filter((line) => line.length <= 90).length
  return short / lines.length > 0.8
}

export default looksLikeAsciiArt

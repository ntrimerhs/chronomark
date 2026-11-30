/* SVG from the model, cleaned before it is shown.

   An SVG loaded through <img> cannot run script, which is the real protection.
   This is the second one: tags and attributes that have no business in a
   teaching diagram are removed, so a copy of the answer pasted somewhere less
   careful is still just a picture. It lives in its own module so the rule can be
   tested without a browser. */

const START_RE = /^<svg[\s>]/i

export function cleanSvg(source) {
  const text = String(source ?? '').trim()
  if (!START_RE.test(text)) return ''
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-zA-Z]+\s*=\s*"[^"]*"/g, '')
    .replace(/\son[a-zA-Z]+\s*=\s*'[^']*'/g, '')
    .replace(/javascript:/gi, '')
}

export function svgDataUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export default cleanSvg

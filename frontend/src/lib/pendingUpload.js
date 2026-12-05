/* What the landing page hands to the workspace.

   A visitor can type a question in the hero box, attach a file, or both. None of
   that can ride in the URL, so it is handed over in memory, exactly once. A
   reload before the workspace picks it up loses it, which is the honest
   behaviour: nothing was uploaded and nothing was asked. */

let pending = { file: null, prompt: '' }

export function setPendingFile(file) {
  pending = { ...pending, file: file || null }
}

export function setPendingPrompt(text) {
  pending = { ...pending, prompt: String(text || '') }
}

export function takePending() {
  const taken = pending
  pending = { file: null, prompt: '' }
  return taken
}

export function setPendingUpload(file) {
  setPendingFile(file)
}

export function takePendingUpload() {
  const file = pending.file
  pending = { ...pending, file: null }
  return file
}

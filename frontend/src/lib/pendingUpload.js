/* The file a visitor picked on the landing page, waiting for the workspace.

   The composer is a doorway: the file is chosen on the marketing page and the
   analysis happens in /workspaces. A File cannot ride in the URL or in history
   state, so it is handed over here, in memory, exactly once. A reload before the
   workspace picks it up loses it, which is the honest behaviour: the file was
   never uploaded anywhere. */

let pending = null

export function setPendingUpload(file) {
  pending = file || null
}

export function takePendingUpload() {
  const file = pending
  pending = null
  return file
}

// Server Actions return { error } for rules a user can break (prod Next.js masks
// thrown messages). Rethrow on the client, where dialogs (FormActions) render
// thrown messages and keep the form open.
export function orThrow(result: { error?: string } | void): void {
  if (result?.error) throw new Error(result.error);
}

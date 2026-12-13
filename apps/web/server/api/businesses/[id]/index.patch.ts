// Step 4: the user edits the status and the notes of one business (Notion decision: write them directly
// on businesses.crm_status and businesses.notes, no overrides).
export default defineEventHandler(async (event) => {
  const id = Number(getRouterParam(event, "id"));
  if (!Number.isInteger(id) || id < 1) {
    throw createError({ statusCode: 400, statusMessage: "Invalid id" });
  }

  let patch: BusinessPatch;
  try {
    patch = parseBusinessPatch(await readBody(event));
  } catch (error) {
    if (error instanceof PatchError) throw createError({ statusCode: 400, statusMessage: error.message });
    throw error;
  }

  const row = updateBusiness(useDb(), id, patch);
  if (!row) throw createError({ statusCode: 404, statusMessage: "Business not found" });
  return row;
});

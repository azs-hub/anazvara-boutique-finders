// Adds one line to the contact history of a business (sent by us, or received from the shop).
export default defineEventHandler(async (event) => {
  const id = Number(getRouterParam(event, "id"));
  if (!Number.isInteger(id) || id < 1) throw createError({ statusCode: 400, statusMessage: "Invalid id" });

  let input: OutreachInput;
  try {
    input = parseOutreachInput(await readBody(event));
  } catch (error) {
    if (error instanceof PatchError) throw createError({ statusCode: 400, statusMessage: error.message });
    throw error;
  }

  const result = addOutreach(useDb(), id, input);
  if (!result) throw createError({ statusCode: 404, statusMessage: "Business not found" });
  setResponseStatus(event, 201);
  return result;
});

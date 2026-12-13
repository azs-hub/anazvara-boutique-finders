// The shop panel: one business and its contact history.
export default defineEventHandler((event) => {
  const id = Number(getRouterParam(event, "id"));
  if (!Number.isInteger(id) || id < 1) throw createError({ statusCode: 400, statusMessage: "Invalid id" });

  const detail = getBusinessDetail(useDb(), id);
  if (!detail) throw createError({ statusCode: 404, statusMessage: "Business not found" });
  return detail;
});

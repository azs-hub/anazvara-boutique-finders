The `places-*.json` fixtures are hand-written, not recorded: no Google Cloud project
existed when Phase 2c was built. They follow the Text Search (New) response shape for the
field mask in config/app.json (places.id, places.displayName, places.location,
places.websiteUri, nextPageToken; websiteUri on one result only, since many shops have none) and Google's JSON error format. Place ids and names are made up or taken
from the OSM data; none is a reference shop.

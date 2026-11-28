// Runs once, on the first start with an empty data volume (docker-entrypoint-initdb.d).
// The application connects as this user, with readWrite on its own database only — never as root
// (#94). Module isolation inside the database is the collection prefix, guarded by lint.
const dbName = process.env.MONGO_DB;
db.getSiblingDB(dbName).createUser({
  user: process.env.MONGO_APP_USER,
  pwd: process.env.MONGO_APP_PASSWORD,
  roles: [{ role: 'readWrite', db: dbName }],
});

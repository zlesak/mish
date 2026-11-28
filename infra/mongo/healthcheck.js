// Container healthcheck for mongo (compose.yaml). Healthy = this node is PRIMARY of rs0.
// The first run after the real mongod is up finds the replica set uninitialised and initiates it;
// the container turns healthy on a later run, once the election has made this node PRIMARY.
// Credentials come from the container environment, so the root password never appears on a
// command line (visible in `ps`).
try {
  db.getSiblingDB('admin').auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
  if (rs.status().myState !== 1) quit(1);
} catch (e) {
  if (e.codeName === 'NotYetInitialized') {
    // The member host is the service name, so every container reaches the node under the same
    // name the replica set advertises.
    rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'mongo:27017' }] });
  }
  quit(1);
}

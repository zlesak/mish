// A probe of smoke.sh that never got an answer (no connection, or a certificate it cannot verify) measured nothing: it
// names the error and ends with exit code 3, which smoke.sh tells from a failed check of what the probe measures.
export function noConnection(error) {
  const code = error.code ?? error.name;
  const kind = /CERT|UNABLE_TO/.test(code) ? 'certificate' : 'connection';
  console.error(`${kind} error: ${code}: ${error.message}`);
  process.exit(3);
}

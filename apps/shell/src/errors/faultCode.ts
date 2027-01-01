/**
 * A code for a fault no request names (#993): eight random hex digits, as the code of a request looks, so it can be read
 * over the phone. It says nothing about who or where; it goes with the report of the fault (/api/rum) and into its log.
 */
export function newFaultCode(): string {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint16Array(2));
  const group = (n: number) => n.toString(16).padStart(4, '0').toUpperCase();
  return `${group(high)}-${group(low)}`;
}

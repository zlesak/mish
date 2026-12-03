import * as THREE from 'three';

/** The two ends of a camera flight: camera positions and orbit targets. */
export interface OrbitEnds {
  startPos: THREE.Vector3;
  targetPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
}

/** Below this sine of the polar angle the direction is on a pole, where the azimuth means nothing. */
const ON_POLE = 1e-9;

/**
 * A point of a flight that orbits around the target (#268) in the orbit's own spherical coordinates, the ones
 * OrbitControls uses with its fixed up (+y): the distance and the polar angle change linearly, the azimuth turns the
 * shorter way round, and the target moves linearly.
 *
 * - A straight line between two camera positions crosses the model whenever the view direction changes a lot (front →
 *   back passed exactly through the target); this path keeps at least the smaller of the two end distances.
 * - The polar angle stays between the two ends, so the path never crosses a pole. A great circle (DEVCR N1) went over
 *   the top on front ↔ top and turned the picture upside down within one frame; here the picture turns smoothly.
 * - Opposite azimuths (front → back) always turn the same way: past the model's +x side.
 * - An end on a pole has no azimuth of its own and takes the other end's, so the flight does not spin there.
 *
 * Pure: writes into `position` and `target`, keeps no state.
 *
 * @param flight - the two ends
 * @param t - progress 0–1 (already eased)
 */
export function orbitPoint(flight: OrbitEnds, t: number, position: THREE.Vector3, target: THREE.Vector3): void {
  target.lerpVectors(flight.startTarget, flight.endTarget, t);
  const from = new THREE.Spherical().setFromVector3(flight.startPos.clone().sub(flight.startTarget));
  const to = new THREE.Spherical().setFromVector3(flight.targetPos.clone().sub(flight.endTarget));
  if (from.radius === 0 || to.radius === 0) {
    position.lerpVectors(flight.startPos, flight.targetPos, t);
    return;
  }
  const fromOnPole = Math.sin(from.phi) < ON_POLE;
  const toOnPole = Math.sin(to.phi) < ON_POLE;
  const fromTheta = fromOnPole && !toOnPole ? to.theta : from.theta;
  const toTheta = toOnPole && !fromOnPole ? from.theta : to.theta;
  // The shorter way round, in (−π, π]: exactly opposite azimuths turn by +π (past +x when starting at the front).
  let turn = (toTheta - fromTheta) % (2 * Math.PI);
  if (turn > Math.PI) turn -= 2 * Math.PI;
  if (turn <= -Math.PI) turn += 2 * Math.PI;
  const point = new THREE.Spherical(
    from.radius + (to.radius - from.radius) * t,
    from.phi + (to.phi - from.phi) * t,
    fromTheta + turn * t,
  );
  position.setFromSpherical(point).add(target);
}

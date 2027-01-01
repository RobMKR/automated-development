export const check = (ok, message) => {
  if (!ok) throw Error(message);
};

// A definite eligibility refusal can skip one candidate. Transport and
// storage errors must still stop selection rather than silently skipping work.
export class ClaimRefused extends Error {}
export function requireClaim(ok, message) {
  if (!ok) throw new ClaimRefused(message);
}

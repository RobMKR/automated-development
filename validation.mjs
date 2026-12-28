export const check = (ok, message) => {
  if (!ok) throw Error(message);
};

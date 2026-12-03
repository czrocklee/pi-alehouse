/** The recipe Lantern tests mount when the user's file chooses no footer. */
export const TEST_FOOTER = Object.freeze({
  left: Object.freeze(["location", "model", "context"]),
  right: Object.freeze(["cost", "otherStatuses", "approval", "health"]),
});

/** Lantern settings as if the user's ui.footer were TEST_FOOTER whenever it
 * is absent. An explicit `false` still declines the footer. */
export const withTestFooter = (settings) => () => {
  const value = settings();
  return value && { ...value, footer: value.footer ?? TEST_FOOTER };
};

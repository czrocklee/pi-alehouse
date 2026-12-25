export function standaloneStatsHost(tui, focused = true) {
  return {
    tui,
    isFocused: () => focused,
    place: {
      available: () => tui.terminal.rows,
      paintBounds: () => ({ bottom: 0, room: tui.terminal.rows }),
      measure() {},
    },
  };
}

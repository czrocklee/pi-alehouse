// Pi frames records with LF only. Node readline also splits on U+2028 and
// U+2029, both legal inside a JSON string. Let the stream decode split UTF-8.
export function onPiLine(stdout, receive) {
  let partial = "";
  stdout.setEncoding("utf8").on("data", (chunk) => {
    const lines = chunk.split("\n");
    lines[0] = partial + lines[0];
    partial = lines.pop();
    for (const line of lines) receive(line);
  });
  stdout.on("end", () => {
    if (partial) receive(partial);
  });
}

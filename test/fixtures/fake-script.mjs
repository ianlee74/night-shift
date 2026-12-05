// A stand-in intake script for the script connector's tests. The first argument picks what it does.
const mode = process.argv[2];
const items = [
  { ref: "a-1", title: "First", body: "one", url: "https://example.com/1", data: { n: 1 } },
  { ref: 2, title: "Second" },
];
switch (mode) {
  case "lines":
    process.stdout.write("\uFEFF" + items.map((i) => JSON.stringify(i)).join("\n") + "\n\n");
    break;
  case "array":
    process.stdout.write(JSON.stringify(items));
    break;
  case "empty":
    break;
  case "args":
    process.stdout.write(JSON.stringify([{ ref: "args", title: process.argv.slice(3).join(" ") }]));
    break;
  case "env":
    process.stdout.write(JSON.stringify([{ ref: "env", title: `${process.env.PLAIN}|${process.env.API_KEY === "s3cr3t-value" ? "secret ok" : "no secret"}` }]));
    break;
  case "fail":
    process.stderr.write(`boom: key was ${process.env.API_KEY}\n`);
    process.exit(3);
    break;
  case "bad":
    process.stdout.write('{"ref":"x","title":"ok"}\nnot json\n');
    break;
  case "noref":
    process.stdout.write(JSON.stringify([{ title: "no ref" }]));
    break;
  case "badjson-secret":
    process.stdout.write(`[${process.env.API_KEY}`);
    break;
  case "slow":
    setTimeout(() => {}, 60_000);
    break;
}

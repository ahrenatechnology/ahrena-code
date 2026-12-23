// The rules of `answerShell.ts` for programs that reach another machine or account.
import {
  always,
  ask,
  firstOperand,
  hasLongFlag,
  hasShortFlag,
  hasUnresolvedOption,
  isOption,
  MESSAGE_ENDPOINT,
  subcommand,
  texts,
  unreadSend,
  type Rule,
  type Words,
} from "./answerShellWords.ts";
import {
  abbreviatesLongOption,
  ghTargetsOtherHost,
  isReadOnlyGhApi,
  type ShellWord,
} from "./readOnlyShell.ts";

const namesEndpoint = (args: Words): boolean => args.some((arg) => MESSAGE_ENDPOINT.test(arg.text));

// Everything but what a program is known to read needs the ask.

// Every path after the first: the value of a trailing option may follow the destination.
const destinations = (args: Words, valued: ReadonlySet<string> = new Set()): Words =>
  args
    .filter((arg, index) => !isOption(arg.text) && !valued.has(args[index - 1]?.text ?? ""))
    .slice(1);

const GH_VALUED = new Set(["-R", "--repo"]);
const GH_READ_GROUPS = new Set(["search", "status", "browse", "help", "version", "completion"]);
const GH_READ_ACTIONS = new Set(
  "list view status diff checks watch download clone checkout get set-default".split(" "),
);

const GRAPHQL_QUERY = /^(?:-[fF]=?|--(?:raw-)?field=)?query=/;

// One query, written out on the line and not a mutation.
function ghGraphqlQuery(args: Words): boolean {
  if (args.some((arg) => arg.text.startsWith("--input") || arg.substituted)) return false;
  const queries = args.filter((arg) => GRAPHQL_QUERY.test(arg.text));
  const [query] = queries;
  if (queries.length !== 1 || query === undefined || query.dynamic) return false;
  const body = query.text.replace(GRAPHQL_QUERY, "");
  return !body.startsWith("@") && !/\bmutation\b/i.test(body);
}

export const gh: Rule = (args) => {
  const start = firstOperand(args, GH_VALUED);
  const group = args[start]?.text;
  if (group === undefined || GH_READ_GROUPS.has(group)) return "allowed";
  const rest = args.slice(start + 1);
  if (group === "api")
    return ask(
      ghTargetsOtherHost(texts(args)) ||
        hasUnresolvedOption(rest) ||
        (rest.some((arg) => arg.text === "graphql")
          ? !ghGraphqlQuery(rest)
          : !isReadOnlyGhApi(texts(rest))),
    );
  // Both print the token.
  if (group === "auth" && (hasShortFlag(rest, /t/) || hasLongFlag(rest, ["--show-token"])))
    return "needs-ask";
  return ask(!GH_READ_ACTIONS.has(subcommand(rest, GH_VALUED)));
};

export const glab: Rule = (args) => {
  const start = firstOperand(args, GH_VALUED);
  const group = args[start]?.text;
  if (group === undefined || GH_READ_GROUPS.has(group)) return "allowed";
  return ask(!GH_READ_ACTIONS.has(subcommand(args.slice(start + 1), GH_VALUED)));
};

// curl's short options that take a value, which ends the cluster that holds one.
const CURL_VALUED = "AbcCdDeEFhHKmoPQrtTuUwxXyYz";
const CURL_SENDS = [
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--data-ascii",
  "--form",
  "--form-string",
  "--json",
  "--upload-file",
  "--config",
  "--unix-socket",
  "--mail-from",
  "--mail-rcpt",
];
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// A long option or enough of its start to name it.
const spells = (name: string, full: ReadonlyArray<string>): boolean =>
  full.includes(name) || (name.length >= 5 && abbreviatesLongOption(name, full));

function curlWordSends(word: string, next: string): boolean {
  if (word.startsWith("--")) {
    const equals = word.indexOf("=");
    // `--expand-data` is `--data` with variables filled in.
    const name = (equals === -1 ? word : word.slice(0, equals)).replace(/^--expand-/, "--");
    const value = equals === -1 ? next : word.slice(equals + 1);
    if (name === "--url") return false;
    if (name === "--header") return value.startsWith("@");
    // `name@file` reads the file into the request.
    if (name === "--url-query" || name === "--variable") return /^[^=]*@/.test(value);
    if (spells(name, ["--request"])) return !READ_METHODS.has(value.toUpperCase());
    return spells(name, CURL_SENDS);
  }
  if (!isOption(word)) return false;
  for (let at = 1; at < word.length; at += 1) {
    const flag = word.charAt(at);
    const value = word.slice(at + 1) || next;
    if ("dFTK".includes(flag)) return true;
    if (flag === "X") return !READ_METHODS.has(value.toUpperCase());
    if (flag === "H") return value.startsWith("@");
    if (CURL_VALUED.includes(flag)) return false;
  }
  return false;
}

export const curl: Rule = (args, context) => {
  if (namesEndpoint(args)) return "message";
  const sends =
    hasUnresolvedOption(args) ||
    args.some(
      (arg, index) =>
        // A substitution puts the output of a command into the request.
        arg.substituted ||
        arg.text.startsWith("@") ||
        curlWordSends(arg.text, args[index + 1]?.text ?? ""),
    );
  return sends ? unreadSend(context) : "allowed";
};

const WGET_SENDS = ["--post-data", "--post-file", "--body-data", "--body-file", "--method"];

// `-e` runs a wgetrc command, whose name ignores case, `-` and `_`.
const wgetCommandSends = (args: Words): boolean =>
  args.some((arg, index) => {
    const short = /^-[A-Za-df-z]*e(.*)$/s.exec(arg.text);
    if (short === null && !abbreviatesLongOption(arg.text, ["--execute"])) return false;
    const equals = arg.text.indexOf("=");
    const joined = short?.[1] ?? (equals === -1 ? "" : arg.text.slice(equals + 1));
    const command = (joined || (args[index + 1]?.text ?? "")).toLowerCase().replace(/[-_\s]/g, "");
    return /^((post|body)(data|file)|method)=/.test(command);
  });

export const wget: Rule = (args, context) => {
  if (namesEndpoint(args)) return "message";
  const sends =
    hasUnresolvedOption(args) ||
    args.some((arg) => arg.substituted) ||
    hasLongFlag(args, WGET_SENDS) ||
    wgetCommandSends(args);
  return sends ? unreadSend(context) : "allowed";
};

const HTTPIE_VALUED = new Set(["-a", "--auth", "-o", "--output", "-p", "--print", "--timeout"]);
// `name=value`, `name:=json` and `name@file` are a body; `name==value` and `Header:value` are not.
const HTTPIE_BODY_ITEM = /^[^=:]*(:=|=(?!=)|@)/;

// HTTPie and xh: the method is a bare word, and body items make the request a POST.
export const httpie: Rule = (args, context, command) => {
  if (namesEndpoint(args)) return "message";
  const operands = texts(args).filter(
    (word, index) => !isOption(word) && !HTTPIE_VALUED.has(args[index - 1]?.text ?? ""),
  );
  const method = /^(?!localhost$)[A-Za-z]+$/.test(operands[0] ?? "") ? operands[0] : undefined;
  const items = operands.slice(method === undefined ? 1 : 2);
  const sends =
    hasUnresolvedOption(args) ||
    args.some((arg) => arg.substituted) ||
    command.fed ||
    hasShortFlag(args, /f/) ||
    hasLongFlag(args, ["--form", "--multipart", "--raw"]) ||
    (method !== undefined && !READ_METHODS.has(method.toUpperCase())) ||
    items.some((item) => HTTPIE_BODY_ITEM.test(item));
  return sends ? unreadSend(context) : "allowed";
};

const AWS_VALUED = new Set(["--region", "--profile", "--output", "--query", "--color"]);
const S3_VALUED = new Set([...AWS_VALUED, "--exclude", "--include"]);

export const aws: Rule = (args) => {
  const long = args.filter((arg) => arg.text.length > 6);
  if (hasLongFlag(long, ["--endpoint-url"])) return "needs-ask";
  const start = firstOperand(args, AWS_VALUED);
  const [service = "", operation = ""] = texts(args.slice(start));
  // Mail, and a text message to a phone.
  if (/^sesv?2?$/.test(service) && operation.startsWith("send")) return "message";
  if (service === "sns" && operation === "publish" && hasLongFlag(long, ["--phone-number"]))
    return "message";
  if (service === "s3") {
    if (hasUnresolvedOption(args) || hasLongFlag(args, ["--delete", "--acl", "--grants"]))
      return "needs-ask";
    if (operation === "ls" || operation === "presign") return "allowed";
    // A download only: the destination stays on this machine.
    return ask(
      !["cp", "sync"].includes(operation) ||
        destinations(args.slice(start + 2), S3_VALUED).some(
          (path) => path.dynamic || path.text.startsWith("s3://"),
        ),
    );
  }
  const reads = /^(describe|list|get|head|batch-get|filter|tail|lookup|help)($|-)/;
  return ask(!(service === "" || service === "help" || reads.test(operation)));
};

const CLOUD_VALUED = new Set([
  "--project",
  "--region",
  "--zone",
  "--account",
  "--configuration",
  "--subscription",
  "--format",
  "--output",
  "-o",
]);
const CLOUD_READS = ["list", "describe", "show", "get", "read", "version", "info", "help"];

// `gcloud` and `az` name the action before the options, so a read word after one is only a value.
export const cloud: Rule = (args) => {
  const words = texts(args.slice(firstOperand(args, CLOUD_VALUED)));
  const end = words.findIndex(isOption);
  const command = end === -1 ? words : words.slice(0, end);
  return ask(command.length > 0 && !command.some((word) => CLOUD_READS.includes(word)));
};

const DOCKER_VALUED = new Set([
  "-H",
  "--host",
  "--context",
  "-f",
  "--file",
  "-p",
  "--project-name",
  "-l",
  "--log-level",
  "--config",
]);
const DOCKER_GROUPS = new Set(
  "compose image container volume network system buildx builder manifest".split(" "),
);

export const docker: Rule = (args) => {
  const words = texts(args);
  const start = firstOperand(args, DOCKER_VALUED);
  const first = words[start] ?? "";
  const grouped = DOCKER_GROUPS.has(first);
  const action = grouped ? subcommand(args.slice(start + 1), DOCKER_VALUED) : first;
  const removesVolumes = hasShortFlag(args, /v/) || hasLongFlag(args, ["--volumes"]);
  const removesImages = first === "rmi" || (first === "image" && /^(rm|remove)$/.test(action));
  // A computed word matters where it may be the action, or an option of one that discards or mounts.
  const open =
    args
      .slice(0, start + (grouped ? 2 : 1))
      .some((arg) => arg.splits === true && arg.text.startsWith("$")) ||
    (/^(down|rm|remove|run|create|build)$/.test(action) && hasUnresolvedOption(args));
  return ask(
    open ||
      removesImages ||
      words.includes("prune") ||
      (first === "volume" && /^(rm|remove)$/.test(action)) ||
      (/^(down|rm|remove)$/.test(action) && removesVolumes) ||
      ["push", "login", "logout"].includes(action) ||
      words.includes("--push") ||
      // A mounted directory or the host's privileges let the container delete what is outside it.
      (["run", "create"].includes(action) &&
        words.some((word) =>
          /^(-[A-Za-z]*v|--volume|--mount|--privileged)($|=|[/.$~])/.test(word),
        )),
  );
};

const GSUTIL_VALUED = new Set(["-a", "-j", "-z", "-L", "-s", "-x"]);

export const gsutil: Rule = (args) => {
  const start = firstOperand(args, new Set(["-o", "-h"]));
  const operation = args[start]?.text ?? "";
  const rest = args.slice(start + 1);
  if (["", "ls", "cat", "stat", "du", "hash", "help", "version"].includes(operation))
    return "allowed";
  return ask(
    !["cp", "rsync"].includes(operation) ||
      destinations(rest, GSUTIL_VALUED).some(
        (path) => path.dynamic || /^(gs|s3):\/\//.test(path.text),
      ) ||
      hasShortFlag(rest, /d/) ||
      hasUnresolvedOption(rest),
  );
};

// A client of the user's mail or chat.
export const messenger: Rule = (args) => {
  const words = texts(args).map((word) => word.toLowerCase());
  if (words.some((word) => /^(send|reply|forward)$/.test(word))) return "message";
  return ask(words.some((word) => /^(delete|remove|trash|create|update|upload|share)$/.test(word)));
};

// A shortcut does anything its author gave it, so running one asks.
export const shortcuts: Rule = (args) => {
  if (subcommand(args) !== "run") return ask(subcommand(args) === "sign");
  return args.some((arg) => /send|message|mail|sms/i.test(arg.text)) ? "message" : "needs-ask";
};

// `host:path`, or a URL: another machine.
const isRemote = (word: ShellWord): boolean => /^[^/]*:/.test(word.text);

// A computed destination may be remote.
const computedDestination = (args: Words): boolean =>
  destinations(args).some((path) => path.dynamic);

export const scp: Rule = (args) => ask(args.some(isRemote) || computedDestination(args));

// `-e` names the program rsync runs to reach the other side.
export const rsync: Rule = (args) =>
  ask(
    hasUnresolvedOption(args) ||
      computedDestination(args) ||
      hasShortFlag(args, /e/) ||
      hasLongFlag(args, ["--rsh", "--rsync-path"]) ||
      args.some((arg) => isRemote(arg) || /^--(del|remove-s)/.test(arg.text)),
  );

export const MESSAGE_SENDERS = "mail mailx sendmail mutt neomutt msmtp swaks imsg".split(" ");

export const messageSender = always("message");

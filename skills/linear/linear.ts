#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ENDPOINT = "https://api.linear.app/graphql";
const ENV_FILE = join(homedir(), ".envs/linear/.env");

function apiKey(): string {
	if (process.env.LINEAR_API_KEY) return process.env.LINEAR_API_KEY;
	const line = readFileSync(ENV_FILE, "utf-8")
		.split("\n")
		.find((l) => l.startsWith("LINEAR_API_KEY="));
	if (!line) fail(`LINEAR_API_KEY missing from ${ENV_FILE}`);
	return line.slice("LINEAR_API_KEY=".length).trim();
}

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
	const res = await fetch(ENDPOINT, {
		method: "POST",
		headers: { Authorization: apiKey(), "content-type": "application/json" },
		body: JSON.stringify({ query, variables }),
	});
	const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: { message: string }[] };
	if (!res.ok || body.errors?.length || !body.data) {
		fail(`Linear API ${res.status}: ${body.errors?.map((e) => e.message).join("; ") ?? "no data"}`);
	}
	return body.data;
}

function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string> } {
	const positional: string[] = [];
	const flags: Record<string, string> = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg.startsWith("--")) {
			const next = argv[i + 1];
			if (next === undefined || next.startsWith("--")) flags[arg.slice(2)] = "true";
			else flags[arg.slice(2)] = argv[++i];
		} else positional.push(arg);
	}
	return { positional, flags };
}

function textFlag(flags: Record<string, string>, name: string): string | undefined {
	const file = flags[`${name}-file`];
	if (file) return readFileSync(file === "-" ? 0 : file, "utf-8");
	return flags[name];
}

function list(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

interface Team {
	id: string;
	key: string;
	name: string;
	states: { nodes: { id: string; name: string; type: string }[] };
}

const teamCache = new Map<string, Team>();

async function team(key: string): Promise<Team> {
	const cached = teamCache.get(key);
	if (cached) return cached;
	const data = await gql<{ teams: { nodes: Team[] } }>(
		`query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes {
			id key name
			states { nodes { id name type } }
		} } }`,
		{ key },
	);
	const found = data.teams.nodes[0] ?? fail(`team not found: ${key}`);
	teamCache.set(key, found);
	return found;
}

async function allLabels(teamKey: string): Promise<{ id: string; name: string; scope: string }[]> {
	const data = await gql<{ issueLabels: { nodes: { id: string; name: string; team: { key: string } | null }[] } }>(
		`{ issueLabels(first: 100) { nodes { id name team { key } } } }`,
	);
	return data.issueLabels.nodes
		.filter((l) => l.team === null || l.team.key === teamKey)
		.map((l) => ({ id: l.id, name: l.name, scope: l.team ? "team" : "workspace" }));
}

async function stateId(teamKey: string, name: string): Promise<string> {
	const t = await team(teamKey);
	const state = t.states.nodes.find((s) => s.name.toLowerCase() === name.toLowerCase());
	return state?.id ?? fail(`state "${name}" not in ${teamKey}: ${t.states.nodes.map((s) => s.name).join(", ")}`);
}

async function labelIds(teamKey: string, names: string[]): Promise<string[]> {
	if (names.length === 0) return [];
	const all = await allLabels(teamKey);
	return names.map((name) => {
		const label = all.find((l) => l.name.toLowerCase() === name.toLowerCase());
		return label?.id ?? fail(`label "${name}" not found: ${all.map((l) => l.name).join(", ")}`);
	});
}

async function projectId(name: string): Promise<string> {
	const data = await gql<{ projects: { nodes: { id: string; name: string }[] } }>(
		`query($name: String!) { projects(filter: { name: { eqIgnoreCase: $name } }) { nodes { id name } } }`,
		{ name },
	);
	return data.projects.nodes[0]?.id ?? fail(`project not found: ${name}`);
}

async function userId(who: string): Promise<string> {
	if (who === "me") return (await gql<{ viewer: { id: string } }>(`{ viewer { id } }`)).viewer.id;
	const data = await gql<{ users: { nodes: { id: string }[] } }>(
		`query($who: String!) { users(filter: { or: [{ email: { eq: $who } }, { name: { eqIgnoreCase: $who } }, { displayName: { eqIgnoreCase: $who } }] }) { nodes { id } } }`,
		{ who },
	);
	return data.users.nodes[0]?.id ?? fail(`user not found: ${who}`);
}

interface IssueRef {
	id: string;
	identifier: string;
	url: string;
	team: { key: string };
	labels: { nodes: { id: string; name: string }[] };
}

async function issueRef(identifier: string): Promise<IssueRef> {
	const data = await gql<{ issue: IssueRef }>(
		`query($id: String!) { issue(id: $id) { id identifier url team { key } labels { nodes { id name } } } }`,
		{ id: identifier },
	);
	return data.issue;
}

const ISSUE_LINE = `identifier title url priority state { name } project { name } assignee { name } labels { nodes { name } }`;

interface IssueLine {
	identifier: string;
	title: string;
	url: string;
	priority: number;
	state: { name: string };
	project: { name: string } | null;
	assignee: { name: string } | null;
	labels: { nodes: { name: string }[] };
}

function printIssueLine(i: IssueLine): void {
	const labels = i.labels.nodes.map((l) => l.name).join(",");
	const extras = [i.project?.name, labels && `[${labels}]`, i.assignee?.name].filter(Boolean).join(" ");
	console.log(`${i.identifier}\t${i.state.name}\t${i.title}${extras ? `\t${extras}` : ""}\t${i.url}`);
}

async function issueInput(flags: Record<string, string>, teamKey: string): Promise<Record<string, unknown>> {
	const input: Record<string, unknown> = {};
	if (flags.title) input.title = flags.title;
	const description = textFlag(flags, "description");
	if (description !== undefined) input.description = description;
	if (flags.state) input.stateId = await stateId(teamKey, flags.state);
	if (flags.project) input.projectId = flags.project === "none" ? null : await projectId(flags.project);
	if (flags.priority) input.priority = Number(flags.priority);
	if (flags.assignee) input.assigneeId = flags.assignee === "none" ? null : await userId(flags.assignee);
	if (flags.parent) input.parentId = (await issueRef(flags.parent)).id;
	if (flags.estimate) input.estimate = Number(flags.estimate);
	if (flags.due) input.dueDate = flags.due;
	return input;
}

const commands: Record<string, (positional: string[], flags: Record<string, string>) => Promise<void>> = {
	async teams() {
		const data = await gql<{ teams: { nodes: { key: string; name: string }[] } }>(`{ teams { nodes { key name } } }`);
		for (const t of data.teams.nodes) console.log(`${t.key}\t${t.name}`);
	},

	async states(_, flags) {
		const t = await team(flags.team ?? "KIR");
		for (const s of t.states.nodes) console.log(`${s.name}\t${s.type}`);
	},

	async labels(_, flags) {
		for (const l of await allLabels(flags.team ?? "KIR")) console.log(`${l.name}\t${l.scope}`);
	},

	async projects() {
		const data = await gql<{ projects: { nodes: { name: string; url: string; state: string; teams: { nodes: { key: string }[] } }[] } }>(
			`{ projects(first: 100) { nodes { name url state teams { nodes { key } } } } }`,
		);
		for (const p of data.projects.nodes) {
			console.log(`${p.name}\t${p.state}\t${p.teams.nodes.map((t) => t.key).join(",")}\t${p.url}`);
		}
	},

	async issues(_, flags) {
		const filter: Record<string, unknown> = { team: { key: { eq: flags.team ?? "KIR" } } };
		if (flags.state) filter.state = { name: { eqIgnoreCase: flags.state } };
		if (flags.project) filter.project = { name: { eqIgnoreCase: flags.project } };
		if (flags.label) filter.labels = { name: { eqIgnoreCase: flags.label } };
		if (flags.assignee) filter.assignee = { id: { eq: await userId(flags.assignee) } };
		if (flags.query) filter.title = { containsIgnoreCase: flags.query };
		const data = await gql<{ issues: { nodes: IssueLine[] } }>(
			`query($filter: IssueFilter, $first: Int) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${ISSUE_LINE} } } }`,
			{ filter, first: Number(flags.limit ?? 25) },
		);
		for (const i of data.issues.nodes) printIssueLine(i);
	},

	async issue([identifier]) {
		if (!identifier) fail("usage: issue <ID>");
		const data = await gql<{
			issue: IssueLine & { description: string | null; comments: { nodes: { body: string; createdAt: string; user: { name: string } | null }[] } };
		}>(
			`query($id: String!) { issue(id: $id) { ${ISSUE_LINE} description comments(first: 50) { nodes { body createdAt user { name } } } } }`,
			{ id: identifier },
		);
		const i = data.issue;
		printIssueLine(i);
		console.log(`\n${i.description ?? "(no description)"}`);
		for (const c of i.comments.nodes.reverse()) {
			console.log(`\n--- ${c.user?.name ?? "bot"} · ${c.createdAt.slice(0, 16)}\n${c.body}`);
		}
	},

	async create(_, flags) {
		if (!flags.title) fail("usage: create --title <t> [--team KIR] [--description|--description-file] [--state] [--labels a,b] [--project] [--priority 0-4] [--assignee me] [--parent ID]");
		const teamKey = flags.team ?? "KIR";
		const t = await team(teamKey);
		const input = { ...(await issueInput(flags, teamKey)), teamId: t.id, labelIds: await labelIds(teamKey, list(flags.labels)) };
		const data = await gql<{ issueCreate: { issue: { identifier: string; url: string } } }>(
			`mutation($input: IssueCreateInput!) { issueCreate(input: $input) { issue { identifier url } } }`,
			{ input },
		);
		const { identifier, url } = data.issueCreate.issue;
		console.log(flags["id-only"] ? identifier : `${identifier}\t${url}`);
	},

	async update([identifier], flags) {
		if (!identifier) fail("usage: update <ID> [--title] [--description|--description-file] [--state] [--add-labels a,b] [--remove-labels a,b] [--project|none] [--priority] [--assignee|none] [--duplicate-of ID]");
		const ref = await issueRef(identifier);
		const input = await issueInput(flags, ref.team.key);
		const add = await labelIds(ref.team.key, list(flags["add-labels"]));
		const remove = new Set(await labelIds(ref.team.key, list(flags["remove-labels"])));
		if (add.length || remove.size) {
			const current = ref.labels.nodes.map((l) => l.id).filter((id) => !remove.has(id));
			input.labelIds = [...new Set([...current, ...add])];
		}
		if (flags["duplicate-of"]) {
			const original = await issueRef(flags["duplicate-of"]);
			await gql(`mutation($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }`, {
				input: { issueId: ref.id, relatedIssueId: original.id, type: "duplicate" },
			});
			if (!flags.state) input.stateId = await stateId(ref.team.key, "Duplicate");
		}
		if (Object.keys(input).length === 0) fail("nothing to update");
		await gql(`mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`, {
			id: ref.id,
			input,
		});
		console.log(`${ref.identifier}\tupdated\t${ref.url}`);
	},

	async archive(identifiers) {
		if (identifiers.length === 0) fail("usage: archive <ID> [ID...]");
		for (const identifier of identifiers) {
			const ref = await issueRef(identifier);
			await gql(`mutation($id: String!) { issueArchive(id: $id) { success } }`, { id: ref.id });
			console.log(`${ref.identifier}\tarchived\t${ref.url}`);
		}
	},

	async comment([identifier, inline], flags) {
		const body = textFlag(flags, "body") ?? inline;
		if (!identifier || !body) fail("usage: comment <ID> <text> | --body <text> | --body-file <path|->");
		const ref = await issueRef(identifier);
		await gql(`mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`, {
			input: { issueId: ref.id, body },
		});
		console.log(`${ref.identifier}\tcommented\t${ref.url}`);
	},

	async "project-create"(_, flags) {
		if (!flags.name) fail("usage: project-create --name <n> [--teams KIR,..] [--description] [--content|--content-file] [--target-date YYYY-MM-DD]");
		const teamIds = await Promise.all(list(flags.teams ?? "KIR").map(async (key) => (await team(key)).id));
		const input: Record<string, unknown> = { name: flags.name, teamIds };
		if (flags.description) input.description = flags.description;
		const content = textFlag(flags, "content");
		if (content) input.content = content;
		if (flags["target-date"]) input.targetDate = flags["target-date"];
		const data = await gql<{ projectCreate: { project: { name: string; url: string } } }>(
			`mutation($input: ProjectCreateInput!) { projectCreate(input: $input) { project { name url } } }`,
			{ input },
		);
		console.log(`${data.projectCreate.project.name}\t${data.projectCreate.project.url}`);
	},

	async "project-update"([name], flags) {
		if (!name) fail("usage: project-update <name> [--name] [--description] [--content|--content-file] [--target-date YYYY-MM-DD]");
		const input: Record<string, unknown> = {};
		if (flags.name) input.name = flags.name;
		if (flags.description !== undefined) input.description = flags.description;
		const content = textFlag(flags, "content");
		if (content) input.content = content;
		if (flags["target-date"]) input.targetDate = flags["target-date"];
		const data = await gql<{ projectUpdate: { project: { name: string; url: string } } }>(
			`mutation($id: String!, $input: ProjectUpdateInput!) { projectUpdate(id: $id, input: $input) { project { name url } } }`,
			{ id: await projectId(name), input },
		);
		console.log(`${data.projectUpdate.project.name}\t${data.projectUpdate.project.url}`);
	},
};

const [command, ...rest] = process.argv.slice(2);
const run = command ? commands[command] : undefined;
if (!run) fail(`usage: linear.ts <${Object.keys(commands).join("|")}> [args]`);
const { positional, flags } = parseArgs(rest);
await run(positional, flags);

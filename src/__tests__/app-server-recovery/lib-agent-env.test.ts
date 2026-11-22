import {PassThrough} from "node:stream";
import {afterEach, expect, it, vi} from "vitest";
import type {CodexAppServerSupervisor, SupervisedProcessState} from "../../app-server-recovery/CodexAppServerSupervisor";
import {startCodexConnection} from "../../CodexJsonRpcConnection";
import {startAcpServer} from "../../lib";
import {fakeAppServer} from "./fake-app-server";

const capture = vi.hoisted(() => vi.fn<(state: SupervisedProcessState, supervisor: CodexAppServerSupervisor) => void>());

vi.mock("../../CodexJsonRpcConnection", () => ({startCodexConnection: vi.fn()}));
vi.mock(import("../../app-server-recovery/CodexAppServerSupervisor"), async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        CodexAppServerSupervisor: class extends actual.CodexAppServerSupervisor {
            constructor(state: SupervisedProcessState) {
                super(state);
                capture(state, this);
            }
        },
    };
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
});

it("passes per-agent env on the first and recovered app-server with provider precedence", async () => {
    vi.stubEnv("TEST_AGENT_ENV", "host");
    vi.stubEnv("TEST_HOST_ENV", "inherited");
    const first = fakeAppServer();
    const second = fakeAppServer();
    const start = vi.mocked(startCodexConnection);
    start.mockReturnValueOnce(first.connection).mockReturnValueOnce(second.connection);
    const inStream = new PassThrough();
    const outStream = new PassThrough();
    startAcpServer(inStream, outStream, {
        codexPath: "fake-codex",
        modelProvider: "custom",
        config: {model_providers: {custom: {http_headers: {"X-Test": "first-provider"}}}},
        env: {TEST_AGENT_ENV: "agent", CODEX_ACP_PROVIDER_HEADER_0: "agent-override"},
    });
    const [state, supervisor] = capture.mock.calls[0]!;
    try {
        expect(start.mock.calls[0]?.[1]).toMatchObject({
            TEST_HOST_ENV: "inherited",
            TEST_AGENT_ENV: "agent",
            CODEX_ACP_PROVIDER_HEADER_0: "first-provider",
        });

        first.child.die(1);
        await supervisor.current.exited;
        state.providerStartupConfig = {args: [], env: {CODEX_ACP_PROVIDER_HEADER_0: "recovered-provider"}};
        expect(supervisor.spawn().generation).toBe(2);
        expect(start.mock.calls[1]?.[1]).toMatchObject({
            TEST_HOST_ENV: "inherited",
            TEST_AGENT_ENV: "agent",
            CODEX_ACP_PROVIDER_HEADER_0: "recovered-provider",
        });
        expect(process.env["TEST_AGENT_ENV"]).toBe("host");
    } finally {
        first.child.die(0);
        second.child.die(0);
        await supervisor.current.exited;
        inStream.destroy();
        outStream.destroy();
    }
});

package com.emetain.pokemonwebshop.service.ai

import com.emetain.pokemonwebshop.config.AppProperties
import com.emetain.pokemonwebshop.service.MutableClock
import com.emetain.pokemonwebshop.service.testProperties
import com.sun.net.httpserver.HttpServer
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import tools.jackson.databind.ObjectMapper
import java.net.InetSocketAddress
import java.time.Duration
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

/**
 * The OpenAI client against a stand-in server on this machine: what it does with OpenAI's errors. On 2026-12-06 every
 * scan failed with "Probeer het opnieuw" because the account had no credit left.
 */
class OpenAiClientTest {

    private val objectMapper = ObjectMapper()
    private val clock = MutableClock()
    private val accountStatus = AiAccountStatus(clock)
    private val answers = ConcurrentLinkedQueue<Pair<Int, String>>()
    private val calls = AtomicInteger()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/v1/responses") { exchange ->
            calls.incrementAndGet()
            exchange.requestBody.readAllBytes()
            val (status, body) = answers.poll() ?: (500 to "{}")
            val bytes = body.toByteArray()
            exchange.sendResponseHeaders(status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        start()
    }

    private val client = OpenAiClient(
        testProperties().copy(
            openai = AppProperties.OpenAi(apiKey = "test", baseUrl = "http://127.0.0.1:${server.address.port}/v1", timeout = Duration.ofSeconds(5)),
        ),
        objectMapper,
        accountStatus,
    )

    @AfterEach
    fun stop() = server.stop(0)

    private fun ask() = client.json("gpt-test", "Zeg hallo.", "Hallo", "answer", objectMapper.createObjectNode())

    private val ok = 200 to """
        {"status": "completed", "output": [{"type": "message", "content": [{"type": "output_text", "text": "{\"answer\": \"hallo\"}"}]}],
         "usage": {"input_tokens": 10, "output_tokens": 2}}
    """.trimIndent()

    private fun error(status: Int, code: String, type: String = code) =
        status to """{"error": {"message": "Something is wrong", "type": "$type", "code": "$code"}}"""

    @Test
    fun `no credit left is an account problem, and the shop waits before calling again`() {
        answers += error(429, "credit_balance_exhausted", "insufficient_quota")

        val failure = assertFailsWith<AiException> { ask() }
        assertEquals(AiAccountProblem.NO_CREDIT, failure.accountProblem)
        assertEquals(1, calls.get(), "no second try: more tries can't add credit")
        assertEquals(AiAccountProblem.NO_CREDIT, accountStatus.paused())

        // During the pause nothing goes to OpenAI.
        assertEquals(AiAccountProblem.NO_CREDIT, assertFailsWith<AiException> { ask() }.accountProblem)
        assertEquals(1, calls.get())

        // After the pause one call tries again; when it works, the problem is gone for the admin too.
        clock.advance(AiAccountStatus.PAUSE.plusSeconds(1))
        answers += ok
        assertEquals("hallo", ask().json.path("answer").asString())
        assertNull(accountStatus.problem())
    }

    @Test
    fun `the older insufficient_quota code counts as no credit too`() {
        answers += error(429, "insufficient_quota")
        assertEquals(AiAccountProblem.NO_CREDIT, assertFailsWith<AiException> { ask() }.accountProblem)
    }

    @Test
    fun `a wrong key is an account problem`() {
        answers += error(401, "invalid_api_key", "invalid_request_error")
        assertEquals(AiAccountProblem.BAD_KEY, assertFailsWith<AiException> { ask() }.accountProblem)
        assertEquals(AiAccountProblem.BAD_KEY, accountStatus.problem())
    }

    @Test
    fun `a busy moment or an error at OpenAI gets one more try`() {
        answers += error(429, "rate_limit_exceeded", "requests")
        answers += ok
        assertEquals("hallo", ask().json.path("answer").asString())
        assertEquals(2, calls.get())

        answers += error(500, "server_error")
        answers += error(503, "server_error")
        val failure = assertFailsWith<AiException> { ask() }
        assertNull(failure.accountProblem)
        assertEquals(4, calls.get(), "two tries, not more")
        assertNull(accountStatus.problem())
    }

    @Test
    fun `a question OpenAI can't handle isn't tried again`() {
        answers += error(400, "invalid_value", "invalid_request_error")
        assertFailsWith<AiException> { ask() }
        assertEquals(1, calls.get())
    }
}

package com.emetain.pokemonwebshop.service.ai

import com.emetain.pokemonwebshop.config.AppProperties
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.node.ObjectNode
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Component
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.HttpTimeoutException
import java.time.Duration
import java.util.Base64

/** JSON that a text model wrote to a schema, with the tokens it used. */
data class AiTextResult(val json: JsonNode, val inputTokens: Long, val outputTokens: Long)

/** A generated image, with the tokens it used. Null tokens when the provider didn't report them. */
data class AiImageResult(val bytes: ByteArray, val inputTokens: Long?, val outputTokens: Long?)

/**
 * Why a call to the AI failed, in words for the admin. [accountProblem] is set when no call can work until the owner
 * fixes the account, such as no credit left: then "try again" is the wrong advice.
 */
class AiException(
    message: String,
    cause: Throwable? = null,
    val accountProblem: AiAccountProblem? = null,
) : RuntimeException(message, cause)

/** Text and images from an AI provider. Behind an interface, so tests run without OpenAI. */
interface AiClient {
    val configured: Boolean

    /** Asks [model] for JSON that matches [schema]. */
    fun json(model: String, instructions: String, input: String, schemaName: String, schema: ObjectNode): AiTextResult

    fun image(model: String, prompt: String, size: String, quality: String): AiImageResult

    /** Asks [model] to read [image] (a JPEG, PNG or WebP) and answer in JSON that matches [schema]. Phase 11. */
    fun visionJson(
        model: String,
        instructions: String,
        image: ByteArray,
        contentType: String,
        schemaName: String,
        schema: ObjectNode,
    ): AiTextResult = visionJson(model, instructions, listOf(VisionImage("Lees deze kaart.", image, contentType)), schemaName, schema)

    /** Several images in one question, each after its own line of text, such as "De voorkant:". */
    fun visionJson(model: String, instructions: String, images: List<VisionImage>, schemaName: String, schema: ObjectNode): AiTextResult
}

/** A photo for a vision model, with the line of text that goes before it. */
class VisionImage(val label: String, val bytes: ByteArray, val contentType: String)

/**
 * OpenAI's API, called from the backend only: the key never reaches the browser. Text through the Responses API with
 * Structured Outputs, images through the Image API. Nothing is stored at OpenAI (`store: false`). Checked against
 * OpenAI's API docs on 2026-11-12.
 */
@Component
class OpenAiClient(
    properties: AppProperties,
    private val objectMapper: ObjectMapper,
    private val accountStatus: AiAccountStatus,
) : AiClient {

    private val log = LoggerFactory.getLogger(javaClass)
    private val settings = properties.openai
    private val http = HttpClient.newBuilder().connectTimeout(CONNECT_TIMEOUT).build()

    override val configured: Boolean get() = settings.configured

    override fun json(model: String, instructions: String, input: String, schemaName: String, schema: ObjectNode): AiTextResult {
        val body = objectMapper.createObjectNode().apply {
            put("model", model)
            put("instructions", instructions)
            put("input", input)
            put("store", false)
            format(schemaName, schema)
        }
        return structured(post("/responses", body))
    }

    /**
     * The photo goes inline as a data URL with `detail: high`, so small print such as a collector number stays
     * readable; a phone photo scaled to 1280 pixels is about a thousand tokens. Nothing is stored at OpenAI.
     */
    override fun visionJson(
        model: String,
        instructions: String,
        images: List<VisionImage>,
        schemaName: String,
        schema: ObjectNode,
    ): AiTextResult {
        val body = objectMapper.createObjectNode().apply {
            put("model", model)
            put("instructions", instructions)
            put("store", false)
            putArray("input").addObject().apply {
                put("role", "user")
                putArray("content").apply {
                    images.forEach { image ->
                        addObject().put("type", "input_text").put("text", image.label)
                        addObject()
                            .put("type", "input_image")
                            .put("image_url", "data:${image.contentType};base64," + Base64.getEncoder().encodeToString(image.bytes))
                            .put("detail", "high")
                    }
                }
            }
            format(schemaName, schema)
        }
        return structured(post("/responses", body))
    }

    private fun ObjectNode.format(schemaName: String, schema: ObjectNode) {
        putObject("text").putObject("format").apply {
            put("type", "json_schema")
            put("name", schemaName)
            put("strict", true)
            set("schema", schema)
        }
    }

    private fun structured(response: JsonNode): AiTextResult {
        if (response.path("status").asString() == "incomplete") {
            throw AiException("OpenAI stopte halverwege (${response.path("incomplete_details").path("reason").asString("onbekend")}). Probeer het opnieuw.")
        }
        val content = response.path("output")
            .filter { it.path("type").asString() == "message" }
            .flatMap { it.path("content").toList() }
        content.firstOrNull { it.path("type").asString() == "refusal" }?.let {
            throw AiException("OpenAI wilde deze tekst niet schrijven: ${it.path("refusal").asString()}")
        }
        val text = content.firstOrNull { it.path("type").asString() == "output_text" }?.path("text")?.asString()
            ?: throw AiException("OpenAI gaf geen tekst terug. Probeer het opnieuw.")
        val json = try {
            objectMapper.readTree(text)
        } catch (exception: Exception) {
            throw AiException("OpenAI gaf tekst terug die we niet konden lezen. Probeer het opnieuw.", exception)
        }
        val usage = response.path("usage")
        return AiTextResult(json, usage.path("input_tokens").asLong(0), usage.path("output_tokens").asLong(0))
    }

    override fun image(model: String, prompt: String, size: String, quality: String): AiImageResult {
        val body = objectMapper.createObjectNode().apply {
            put("model", model)
            put("prompt", prompt)
            put("size", size)
            put("quality", quality)
            put("output_format", "webp")
            put("n", 1)
        }
        val response = post("/images/generations", body)
        val encoded = response.path("data").firstOrNull()?.path("b64_json")?.asString()?.takeIf { it.isNotEmpty() }
            ?: throw AiException("OpenAI gaf geen afbeelding terug. Probeer het opnieuw.")
        val usage = response.path("usage")
        return AiImageResult(
            bytes = Base64.getDecoder().decode(encoded),
            inputTokens = usage.path("input_tokens").takeIf { it.isNumber }?.asLong(),
            outputTokens = usage.path("output_tokens").takeIf { it.isNumber }?.asLong(),
        )
    }

    /**
     * One more try after a short pause when OpenAI was briefly unreachable, busy (429 without a credit problem) or had
     * an error of its own (5xx). Not after a timeout: the customer has already waited long enough. An account problem
     * (no credit, a wrong key) pauses every call for [AiAccountStatus.PAUSE], see there.
     */
    private fun post(path: String, body: JsonNode): JsonNode {
        if (!configured) throw AiException("Er is geen OpenAI-sleutel ingesteld.")
        accountStatus.paused()?.let { throw AiException(accountMessage(it), accountProblem = it) }
        val request = HttpRequest.newBuilder(URI.create(settings.baseUrl.trimEnd('/') + path))
            .timeout(settings.timeout)
            .header("Authorization", "Bearer ${settings.apiKey}")
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(objectMapper.writeValueAsString(body)))
            .build()
        var attempt = 1
        while (true) {
            val outcome = send(path, request)
            if (outcome is Outcome.Answer) {
                accountStatus.clear()
                return outcome.json
            }
            val failure = (outcome as Outcome.Failed).exception
            if (!outcome.retry || attempt >= ATTEMPTS) throw failure
            attempt++
            Thread.sleep(RETRY_PAUSE.toMillis())
        }
    }

    private sealed interface Outcome {
        class Answer(val json: JsonNode) : Outcome
        class Failed(val exception: AiException, val retry: Boolean) : Outcome
    }

    private fun send(path: String, request: HttpRequest): Outcome {
        val response = try {
            http.send(request, HttpResponse.BodyHandlers.ofString())
        } catch (exception: HttpTimeoutException) {
            return Outcome.Failed(AiException("OpenAI antwoordde niet op tijd. Probeer het opnieuw.", exception), retry = false)
        } catch (exception: java.io.IOException) {
            return Outcome.Failed(AiException("We konden OpenAI niet bereiken. Probeer het over een paar minuten opnieuw.", exception), retry = true)
        }
        val json = runCatching { objectMapper.readTree(response.body()) }.getOrNull()
        if (response.statusCode() in SUCCESS) {
            return json?.let(Outcome::Answer) ?: Outcome.Failed(AiException("OpenAI gaf een antwoord dat we niet konden lezen."), retry = false)
        }
        val error = json?.path("error")
        val code = error?.path("code")?.asString().orEmpty()
        val type = error?.path("type")?.asString().orEmpty()
        val status = response.statusCode()
        val problem = when {
            status == UNAUTHORIZED -> AiAccountProblem.BAD_KEY
            status == TOO_MANY && (code in NO_CREDIT || type in NO_CREDIT) -> AiAccountProblem.NO_CREDIT
            else -> null
        }
        if (problem != null) {
            accountStatus.report(problem)
            log.error(
                "OpenAI can't be used: {} ({}). The scanner, pre-grade check, chatbot and AI slides are off until this is fixed: {}",
                error?.path("message")?.asString(), code.ifEmpty { status.toString() }, problem.fix,
            )
            return Outcome.Failed(AiException(accountMessage(problem), accountProblem = problem), retry = false)
        }
        log.warn("OpenAI {} answered {}: {} ({})", path, status, error?.path("message")?.asString(), code)
        val message = when {
            code == "moderation_blocked" -> "OpenAI maakte dit niet, vanwege zijn inhoudsregels. Probeer een andere omschrijving."
            status == TOO_MANY -> "OpenAI is even te druk. Probeer het over een minuut opnieuw."
            status == BAD_REQUEST -> "OpenAI kon deze vraag niet aan: ${error?.path("message")?.asString().orEmpty()}".trim()
            else -> "OpenAI gaf een fout ($status). Probeer het later opnieuw."
        }
        return Outcome.Failed(AiException(message), retry = status == TOO_MANY || status >= SERVER_ERROR)
    }

    /** For the admin, who can fix it. Customers get their own message from the service they used. */
    private fun accountMessage(problem: AiAccountProblem) = when (problem) {
        AiAccountProblem.NO_CREDIT ->
            "Het tegoed bij OpenAI is op. Vul het aan op platform.openai.com (Settings, Billing); binnen 10 minuten werkt het weer."
        AiAccountProblem.BAD_KEY -> "De OpenAI-sleutel klopt niet of is ingetrokken. Zet een nieuwe OPENAI_API_KEY op de server."
    }

    private val AiAccountProblem.fix: String
        get() = when (this) {
            AiAccountProblem.NO_CREDIT -> "add credit at https://platform.openai.com/settings/organization/billing"
            AiAccountProblem.BAD_KEY -> "set a valid OPENAI_API_KEY"
        }

    private companion object {
        val CONNECT_TIMEOUT: Duration = Duration.ofSeconds(10)
        val SUCCESS = 200..299
        const val BAD_REQUEST = 400
        const val UNAUTHORIZED = 401
        const val TOO_MANY = 429
        const val SERVER_ERROR = 500
        const val ATTEMPTS = 2
        val RETRY_PAUSE: Duration = Duration.ofMillis(1500)

        /** OpenAI's error codes and types for an account without credit. */
        val NO_CREDIT = setOf("insufficient_quota", "credit_balance_exhausted", "billing_hard_limit_reached", "billing_not_active")
    }
}

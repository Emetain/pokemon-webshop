package com.emetain.pokemonwebshop.service.ai

import org.springframework.stereotype.Component
import java.time.Clock
import java.time.Duration
import java.time.Instant

/**
 * Why the shop's OpenAI account can't be used at all, as opposed to one call that failed. Trying again doesn't help:
 * the owner has to act in OpenAI's dashboard.
 */
enum class AiAccountProblem {
    /** No credit left (OpenAI's `insufficient_quota` or `credit_balance_exhausted`). */
    NO_CREDIT,

    /** The key is wrong or was revoked (401). */
    BAD_KEY,
}

/**
 * Remembers an [AiAccountProblem] (2026-12-06: every scan failed with "Probeer het opnieuw" while the OpenAI credit
 * was simply used up). For [PAUSE] after the problem the shop doesn't call OpenAI and the scanner, the pre-grade check
 * and the chatbot say they're unavailable, before a customer takes a photo; after that one call tries again, so it
 * works again within minutes once the owner has fixed it. The admin dashboard shows the problem until a call works.
 * In memory only: a restart forgets it, and the next call finds it again.
 */
@Component
class AiAccountStatus(private val clock: Clock) {

    private data class Seen(val problem: AiAccountProblem, val at: Instant)

    @Volatile private var seen: Seen? = null

    fun report(problem: AiAccountProblem) {
        seen = Seen(problem, clock.instant())
    }

    /** A call worked: whatever was wrong is fixed. */
    fun clear() {
        seen = null
    }

    /** The last problem, until a call works again. For the admin. */
    fun problem(): AiAccountProblem? = seen?.problem

    /** The problem while the shop waits before trying OpenAI again; null when calls may go out. */
    fun paused(): AiAccountProblem? = seen?.takeIf { clock.instant().isBefore(it.at.plus(PAUSE)) }?.problem

    companion object {
        val PAUSE: Duration = Duration.ofMinutes(10)
    }
}

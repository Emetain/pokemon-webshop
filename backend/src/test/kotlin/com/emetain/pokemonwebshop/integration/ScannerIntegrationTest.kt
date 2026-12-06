package com.emetain.pokemonwebshop.integration

import com.emetain.pokemonwebshop.domain.Game
import com.emetain.pokemonwebshop.domain.PokemonSpecies
import com.emetain.pokemonwebshop.domain.Role
import com.emetain.pokemonwebshop.repository.PokemonSpeciesRepository
import com.emetain.pokemonwebshop.repository.UserRepository
import com.emetain.pokemonwebshop.service.CatalogImportService
import com.emetain.pokemonwebshop.service.ai.AiAccountProblem
import com.emetain.pokemonwebshop.service.ai.AiAccountStatus
import jakarta.servlet.http.Cookie
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.mock.web.MockMultipartFile
import org.springframework.test.web.servlet.ResultActions
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status

/** Phase 11: the card scanner finds the card in the catalog, and 100 free scans are counted per account. */
class ScannerIntegrationTest : IntegrationTest() {

    @Autowired
    private lateinit var ai: FakeAiClient

    @Autowired
    private lateinit var importService: CatalogImportService

    @Autowired
    private lateinit var userRepository: UserRepository

    @Autowired
    private lateinit var aiAccount: AiAccountStatus

    @Autowired
    private lateinit var speciesRepository: PokemonSpeciesRepository

    private val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 1, 2, 3, 4)

    @AfterEach
    fun reset() {
        ai.failScan = false
        ai.scanAccountProblem = null
        aiAccount.clear()
    }

    private fun scan(session: Cookie?, photo: ByteArray = jpeg): ResultActions {
        val request = multipart("/v1/scanner").file(MockMultipartFile("photo", "kaart.jpg", "image/jpeg", photo)).with(fromRandomIp())
        return mockMvc.perform(if (session != null) request.cookie(session) else request)
    }

    /** A card with a name no other test uses, and what the model reads from its photo. */
    private fun card(): String {
        val name = uniqueWord().replaceFirstChar { it.uppercase() }
        importService.importSet(Game.POKEMON, providerSet(cards = listOf(providerCard(number = "025", name = name))))
        ai.scanReading = """{"game": "pokemon", "name": "$name", "setCode": "XYZ", "setName": null, "number": "25", "finish": "reverse"}"""
        return name
    }

    private fun userId(email: String) = requireNotNull(userRepository.findByEmail(email)).id

    @Test
    fun `a scan finds the card and counts one of the free scans`() {
        val name = card()
        val customer = loggedInUser()

        mockMvc.perform(get("/v1/scanner").cookie(customer)).andExpect(jsonPath("$.scansLeft").value(100))
        scan(customer)
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.match.name").value(name))
            .andExpect(jsonPath("$.match.number").value("025"))
            .andExpect(jsonPath("$.reading.name").value(name))
            .andExpect(jsonPath("$.reading.finish").value("reverse"))
            .andExpect(jsonPath("$.scansLeft").value(99))
    }

    @Test
    fun `a scanned Pokémon card shows its Pokédex number, and whether the Pokédex has it yet`() {
        // Far above the real Pokédex, so this slot belongs to this test.
        val dex = (3_000_000..3_999_999).random()
        speciesRepository.save(PokemonSpecies(dex, "Pikachu", 1))
        val name = uniqueWord().replaceFirstChar { it.uppercase() }
        importService.importSet(Game.POKEMON, providerSet(cards = listOf(providerCard(number = "025", name = name, dexNumbers = setOf(dex)))))
        ai.scanReading = """{"game": "pokemon", "name": "$name", "setCode": null, "setName": null, "number": "25", "finish": "unknown"}"""
        val customer = loggedInUser()

        val first = scan(customer)
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.pokedex.length()").value(1))
            .andExpect(jsonPath("$.pokedex[0].dexNumber").value(dex))
            .andExpect(jsonPath("$.pokedex[0].name").value("Pikachu"))
            .andExpect(jsonPath("$.pokedex[0].inPokedex").value(false))
            .andReturn()
        val cardId = objectMapper.readTree(first.response.contentAsString)["match"]["id"].asLong()
        kotlin.test.assertEquals(cardId, objectMapper.readTree(first.response.contentAsString)["pokedex"][0]["cardId"].asLong())

        // Adding the card to the collection fills the Pokédex slot.
        mockMvc.perform(post("/v1/collection/entries").cookie(customer).json(mapOf("cardId" to cardId))).andExpect(status().isCreated)
        scan(customer).andExpect(jsonPath("$.pokedex[0].inPokedex").value(true))
    }

    @Test
    fun `a card of another game has nothing for the Pokédex`() {
        val name = uniqueWord().replaceFirstChar { it.uppercase() }
        importService.importSet(Game.LORCANA, providerSet(cards = listOf(providerCard(number = "12", name = name, category = null))))
        ai.scanReading = """{"game": "lorcana", "name": "$name", "setCode": null, "setName": null, "number": "12", "finish": "normal"}"""
        scan(loggedInUser()).andExpect(status().isOk).andExpect(jsonPath("$.match.name").value(name)).andExpect(jsonPath("$.pokedex.length()").value(0))
    }

    @Test
    fun `a scan without a result or one that fails at the model doesn't count`() {
        val customer = loggedInUser()
        ai.scanReading = """{"game": "unknown", "name": null, "setCode": null, "setName": null, "number": null}"""
        scan(customer).andExpect(status().isOk).andExpect(jsonPath("$.candidates.length()").value(0)).andExpect(jsonPath("$.scansLeft").value(100))

        ai.failScan = true
        scan(customer).andExpect(status().isBadGateway)
        mockMvc.perform(get("/v1/scanner").cookie(customer)).andExpect(jsonPath("$.scansLeft").value(100))
    }

    @Test
    fun `without OpenAI credit the scanner says it is unavailable instead of try again`() {
        val customer = loggedInUser()
        ai.scanAccountProblem = AiAccountProblem.NO_CREDIT
        scan(customer).andExpect(status().isServiceUnavailable).andExpect(jsonPath("$.error").value("scanner_unavailable"))
        mockMvc.perform(get("/v1/scanner").cookie(customer)).andExpect(jsonPath("$.scansLeft").value(100))

        // The real OpenAI client remembers the problem for a while; here the test does. The page then says so before a
        // photo is taken, nothing goes to OpenAI, and the admin dashboard tells the owner what to do.
        aiAccount.report(AiAccountProblem.NO_CREDIT)
        mockMvc.perform(get("/v1/scanner").cookie(customer)).andExpect(jsonPath("$.available").value(false))
        val photos = ai.scannedPhotos.size
        scan(customer).andExpect(status().isServiceUnavailable)
        kotlin.test.assertEquals(photos, ai.scannedPhotos.size)
        mockMvc.perform(get("/v1/admin/dashboard").cookie(loggedInUser(Role.ADMIN))).andExpect(jsonPath("$.aiProblem").value("NO_CREDIT"))
    }

    @Test
    fun `the pre-grade check says it is unavailable without OpenAI credit`() {
        ai.scanAccountProblem = AiAccountProblem.NO_CREDIT
        pregrade(loggedInUser(Role.ADMIN)).andExpect(status().isServiceUnavailable).andExpect(jsonPath("$.error").value("pregrade_unavailable"))
    }

    @Test
    fun `the 101st scan without Premium asks for Premium`() {
        card()
        val email = uniqueEmail()
        val customer = loggedInUser(email = email)
        userRepository.save(userRepository.findById(userId(email)).get().apply { freeScansUsed = 99 })

        scan(customer).andExpect(status().isOk).andExpect(jsonPath("$.scansLeft").value(0))
        val photos = ai.scannedPhotos.size
        scan(customer).andExpect(status().isForbidden).andExpect(jsonPath("$.error").value("premium_required"))
        // Refused before the photo went anywhere.
        kotlin.test.assertEquals(photos, ai.scannedPhotos.size)
    }

    @Test
    fun `an admin scans without a limit`() {
        card()
        scan(loggedInUser(Role.ADMIN)).andExpect(status().isOk).andExpect(jsonPath("$.scansLeft").doesNotExist())
    }

    @Test
    fun `only logged-in customers scan, and only photos`() {
        scan(null).andExpect(status().isUnauthorized)
        scan(loggedInUser(), "not a photo".toByteArray()).andExpect(status().isBadRequest)
    }

    // The pre-grade check (phase 11): Premium only.

    private fun pregrade(session: Cookie) = mockMvc.perform(
        multipart("/v1/pregrade")
            .file(MockMultipartFile("front", "voor.jpg", "image/jpeg", jpeg))
            .file(MockMultipartFile("back", "achter.jpg", "image/jpeg", jpeg))
            .with(fromRandomIp())
            .cookie(session),
    )

    @Test
    fun `the pre-grade check is Premium only and refuses before the photos go anywhere`() {
        val photos = ai.scannedPhotos.size
        pregrade(loggedInUser()).andExpect(status().isForbidden).andExpect(jsonPath("$.error").value("premium_required"))
        kotlin.test.assertEquals(photos, ai.scannedPhotos.size)
    }

    @Test
    fun `the pre-grade check finds the edges and the wear on both sides`() {
        pregrade(loggedInUser(Role.ADMIN))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.sides[0].side").value("front"))
            .andExpect(jsonPath("$.sides[0].outer.left").value(100))
            .andExpect(jsonPath("$.sides[0].inner.right").value(840))
            .andExpect(jsonPath("$.sides[0].corners[0].position").value("top_left"))
            .andExpect(jsonPath("$.sides[0].surface.condition").value("clean"))
            .andExpect(jsonPath("$.sides[1].side").value("back"))
    }
}

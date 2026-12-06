package com.emetain.pokemonwebshop.dto

/** What the scanner read, so the customer sees why a card was found or not. */
data class ScanReadingDto(
    val game: String?,
    val name: String?,
    val setCode: String?,
    val setName: String?,
    val number: String?,
    /** The finish the scanner saw (`normal`, `holo`, `reverse`), or null: a hint for which version to add. */
    val finish: String? = null,
)

data class ScanResultDto(
    val reading: ScanReadingDto,
    /** One card the scanner is sure of; otherwise null and the customer picks from [candidates]. */
    val match: CardSummaryDto?,
    val candidates: List<CardSummaryDto>,
    /** Free scans left; null with Premium. */
    val scansLeft: Int?,
    /** The Pokémon on the cards found, for the Pokédex (2026-12-06). Empty for other games. */
    val pokedex: List<ScanPokemonDto> = emptyList(),
)

/**
 * A Pokémon on a scanned card: its National Pokédex number, and whether the customer's Pokédex already has it. A card
 * can show more than one Pokémon. Adding the card to the collection fills the slot.
 */
data class ScanPokemonDto(
    val cardId: Long,
    val dexNumber: Int,
    val name: String,
    val inPokedex: Boolean,
)

data class ScannerStatusDto(
    val available: Boolean,
    val premium: Boolean,
    val scansLeft: Int?,
    val freeScans: Int,
)

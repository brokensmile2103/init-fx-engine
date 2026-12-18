<?php
/**
 * Snow Cap Effect.
 *
 * Realistic snow piled on top of featured images or any elements chosen by CSS
 * selector. fx-snowcap.js draws a small inline SVG for each element (no canvas, no
 * library) that follows the element's rounded corners; fx-snowcap.css styles it.
 *
 * @package Init_FX_Engine
 */

defined( 'ABSPATH' ) || exit;

/**
 * Default snow cap settings.
 *
 * @return array
 */
function init_plugin_suite_fx_engine_snowcap_defaults() {
	return array(
		'enabled'        => false,
		'mode'           => 'auto',
		'custom_start'   => '',
		'custom_end'     => '',
		'homepage_only'  => false,
		'selector'       => '.wp-post-image',
		'size'           => 27,
		'sparkle'        => false,
		'shadow'         => true,
		'hide_mobile'    => false,
		'reduced_motion' => true,
	);
}

/**
 * Get the saved snow cap settings merged with defaults.
 *
 * @return array
 */
function init_plugin_suite_fx_engine_get_snowcap_settings() {
	$saved = get_option( 'init_plugin_suite_fx_engine_snowcap', array() );

	return wp_parse_args( is_array( $saved ) ? $saved : array(), init_plugin_suite_fx_engine_snowcap_defaults() );
}

/**
 * Whether snow cap should run today according to its schedule.
 *
 * Uses the same schedule rules as Snowfall (auto: Dec 20 – Dec 31, or custom dates).
 *
 * @param array $snowcap Snow cap settings.
 * @return bool
 */
function init_plugin_suite_fx_engine_snowcap_scheduled( $snowcap ) {
	return init_plugin_suite_fx_engine_snowfall_scheduled( $snowcap );
}

/**
 * Keep only characters that can appear in a CSS selector list.
 *
 * Brackets, quotes, combinators and pseudo-classes are allowed; angle brackets,
 * braces, semicolons and backslashes are removed so nothing but a selector can be saved.
 *
 * @param string $value Raw selector list.
 * @return string
 */
function init_plugin_suite_fx_engine_sanitize_snowcap_selector( $value ) {
	$value = sanitize_text_field( (string) $value );
	$value = preg_replace( '/[^A-Za-z0-9_\-\s,.#:>+~*()\[\]="\'^$|]/', '', $value );
	$value = trim( (string) $value );

	return substr( $value, 0, 300 );
}

add_action( 'wp_enqueue_scripts', 'init_plugin_suite_fx_engine_enqueue_snowcap' );
/**
 * Enqueue the snow cap assets when it should run.
 *
 * @return void
 */
function init_plugin_suite_fx_engine_enqueue_snowcap() {
	$snowcap = init_plugin_suite_fx_engine_get_snowcap_settings();

	if ( empty( $snowcap['enabled'] ) ) {
		return;
	}

	// Homepage only (static front page or blog home — see includes/seasonal.php).
	if ( ! empty( $snowcap['homepage_only'] ) && ! init_plugin_suite_fx_engine_is_homepage_request() ) {
		return;
	}

	if ( ! init_plugin_suite_fx_engine_snowcap_scheduled( $snowcap ) ) {
		return;
	}

	wp_enqueue_style(
		'init-plugin-suite-fx-snowcap',
		INIT_PLUGIN_SUITE_FX_ENGINE_ASSETS_URL . 'css/fx-snowcap.css',
		array(),
		INIT_PLUGIN_SUITE_FX_ENGINE_VERSION
	);

	wp_enqueue_script(
		'init-plugin-suite-fx-snowcap',
		INIT_PLUGIN_SUITE_FX_ENGINE_ASSETS_URL . 'js/fx-snowcap.js',
		array(),
		INIT_PLUGIN_SUITE_FX_ENGINE_VERSION,
		array(
			'in_footer' => true,
			'strategy'  => 'defer',
		)
	);

	$payload = init_plugin_suite_fx_engine_snowcap_payload( $snowcap );

	/**
	 * Filter the configuration passed to the snow cap script on the front end.
	 *
	 * @since 2.0.6
	 *
	 * @param array $payload {
	 *     Snow cap configuration.
	 *
	 *     @type string $selector      CSS selectors of the elements that get snow.
	 *     @type int    $size          Snow height in pixels.
	 *     @type bool   $sparkle       Whether to add twinkling sparkles.
	 *     @type bool   $shadow        Whether to add the soft shadow under the snow.
	 *     @type bool   $hideMobile    Whether to skip screens narrower than 768px.
	 *     @type bool   $reducedMotion Whether to leave sparkles out for "reduce motion".
	 * }
	 * @param array $snowcap Saved snow cap settings.
	 */
	$payload = apply_filters( 'init_plugin_suite_fx_engine_snowcap_config', $payload, $snowcap );

	wp_add_inline_script(
		'init-plugin-suite-fx-snowcap',
		'window.INIT_FX = window.INIT_FX || {}; window.INIT_FX.snowcap = ' . wp_json_encode( init_plugin_suite_fx_engine_snowcap_payload_clean( $payload ) ) . ';',
		'before'
	);
}

/**
 * Minimal, clamped config for fx-snowcap.js.
 *
 * @param array $snowcap Snow cap settings.
 * @return array
 */
function init_plugin_suite_fx_engine_snowcap_payload( $snowcap ) {
	$defaults = init_plugin_suite_fx_engine_snowcap_defaults();
	$selector = init_plugin_suite_fx_engine_sanitize_snowcap_selector( $snowcap['selector'] );

	return array(
		'selector'      => '' !== $selector ? $selector : $defaults['selector'],
		'size'          => max( 18, min( 60, (int) $snowcap['size'] ) ),
		'sparkle'       => ! empty( $snowcap['sparkle'] ),
		'shadow'        => ! empty( $snowcap['shadow'] ),
		'hideMobile'    => ! empty( $snowcap['hide_mobile'] ),
		'reducedMotion' => ! empty( $snowcap['reduced_motion'] ),
	);
}

/**
 * Re-check a (possibly filtered) payload so only expected keys and types reach the page.
 *
 * @param mixed $payload Snow cap configuration.
 * @return array
 */
function init_plugin_suite_fx_engine_snowcap_payload_clean( $payload ) {
	$payload  = is_array( $payload ) ? $payload : array();
	$defaults = init_plugin_suite_fx_engine_snowcap_defaults();
	$selector = init_plugin_suite_fx_engine_sanitize_snowcap_selector( $payload['selector'] ?? '' );

	return array(
		'selector'      => '' !== $selector ? $selector : $defaults['selector'],
		'size'          => max( 10, min( 90, (int) ( $payload['size'] ?? $defaults['size'] ) ) ),
		'sparkle'       => ! empty( $payload['sparkle'] ),
		'shadow'        => ! empty( $payload['shadow'] ),
		'hideMobile'    => ! empty( $payload['hideMobile'] ),
		'reducedMotion' => ! empty( $payload['reducedMotion'] ),
	);
}

/**
 * Sanitize the snow cap settings.
 *
 * @param mixed $input Raw input.
 * @return array
 */
function init_plugin_suite_fx_engine_sanitize_snowcap( $input ) {
	$input    = is_array( $input ) ? $input : array();
	$defaults = init_plugin_suite_fx_engine_snowcap_defaults();
	$mode     = sanitize_key( $input['mode'] ?? 'auto' );
	$start    = sanitize_text_field( $input['custom_start'] ?? '' );
	$end      = sanitize_text_field( $input['custom_end'] ?? '' );
	$date_rx  = '/^\d{4}-\d{2}-\d{2}$/';
	$selector = init_plugin_suite_fx_engine_sanitize_snowcap_selector( $input['selector'] ?? '' );

	return array(
		'enabled'        => ! empty( $input['enabled'] ),
		'mode'           => in_array( $mode, array( 'auto', 'custom' ), true ) ? $mode : 'auto',
		'custom_start'   => preg_match( $date_rx, $start ) ? $start : '',
		'custom_end'     => preg_match( $date_rx, $end ) ? $end : '',
		'homepage_only'  => ! empty( $input['homepage_only'] ),
		'selector'       => '' !== $selector ? $selector : $defaults['selector'],
		'size'           => max( 18, min( 60, intval( $input['size'] ?? $defaults['size'] ) ) ),
		'sparkle'        => ! empty( $input['sparkle'] ),
		'shadow'         => ! empty( $input['shadow'] ),
		'hide_mobile'    => ! empty( $input['hide_mobile'] ),
		'reduced_motion' => ! empty( $input['reduced_motion'] ),
	);
}

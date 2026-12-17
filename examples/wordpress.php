<?php
/**
 * Seyona server-side FAQ delivery — WordPress.
 *
 * Add to your theme's functions.php, then call seyona_faq_html() in the
 * template where the FAQ section belongs.
 *
 * Three things here are not optional, and each one exists so that a problem on
 * our side stays a problem on our side:
 *
 *   - A short timeout. Your page must never wait on us.
 *   - Fail open. Any error renders nothing; the page is otherwise unchanged.
 *   - Cache even the empty response, so a page with no FAQ does not make an
 *     outbound request on every single load.
 *
 * Render the response exactly as received. Everything is escaped before it
 * leaves Seyona, and that guarantee is void if the string is combined with
 * anything else first.
 */

define( 'SEYONA_ACCOUNT_ID', 'YOUR_ACCOUNT_ID' );
define( 'SEYONA_TIMEOUT', 3 );

function seyona_faq_html() {
	$page_url = home_url( add_query_arg( array(), $GLOBALS['wp']->request ) );

	$cache_key = 'seyona_faq_' . md5( $page_url );
	$cached    = get_transient( $cache_key );
	if ( false !== $cached ) {
		return $cached;
	}

	$endpoint = sprintf(
		'https://app.seyona.ai/v1/sites/%s/faq-html?url=%s',
		rawurlencode( SEYONA_ACCOUNT_ID ),
		rawurlencode( $page_url )
	);

	$response = wp_remote_get( $endpoint, array( 'timeout' => SEYONA_TIMEOUT ) );

	$html = '';
	if ( ! is_wp_error( $response ) && 200 === wp_remote_retrieve_response_code( $response ) ) {
		$html = wp_remote_retrieve_body( $response );
	}

	// Cached even when empty. An empty body is a valid answer meaning "no FAQ
	// on this page", not an error to retry.
	set_transient( $cache_key, $html, HOUR_IN_SECONDS );

	return $html;
}

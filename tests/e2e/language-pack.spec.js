// @ts-check
const { test, expect } = require( '@playwright/test' );
const { runFixture, runFixtures } = require( './utils/fixtures' );
const { readOptions, restoreOptions } = require( './utils/options' );
const { createPost, createPosts, deletePosts } = require( './utils/posts' );

const OPTION = 'sortline_post_types';
const INITIALIZED_OPTION = 'sortline_initialized_post_types';
const PAUSES_OPTION = 'sortline_paused_post_types';

const SETTINGS_URL = '/wp-admin/tools.php?page=sortline';
const BOOKS_URL = '/wp-admin/edit.php?post_type=sco_book&page=sortline-reorder-sco_book';

// A language pack as translate.wordpress.org would deliver it, with a few strings. It is written
// on the test site for each test: the repository holds no translation file.
const PACK = {
	op: 'add_language_pack',
	locale: 'it_IT',
	strings: {
		'Content Order Settings': 'Impostazioni di ordinamento',
		'Reorder %s': 'Ordina %s',
		'Save order': 'Salva ordine',
		'Order saved.': 'Ordine salvato.',
	},
	scripts: {
		'assets/js/reorder.js': { 'Moved to position %1$d of %2$d.': 'Spostato in posizione %1$d di %2$d.' },
		'assets/js/query-loop.js': { 'Manual order': 'Ordine manuale' },
	},
};

// What the debug log holds when a string of the plugin is translated too early: the notice of
// WordPress 6.7 and later, and the line of the fixtures mu-plugin, which any version gets.
const CORE_NOTICE = /_load_textdomain_just_in_time.*sortline/;
const FIXTURES_LINE = /Sortline fixtures: string translated before init/;

test.describe( 'With a language pack in wp-content/languages/plugins', () => {
	/** @type {Record<string, any>} */
	let saved = {};
	/** @type {number[]} */
	let posts = [];
	/** @type {number} */
	let loopPage;
	/** @type {number} */
	let logSize;

	test.beforeEach( async () => {
		saved = await readOptions( [ PAUSES_OPTION, INITIALIZED_OPTION, OPTION ] );
		// Marked as initialized, so the site's posts keep their menu_order.
		await restoreOptions( [
			[ PAUSES_OPTION, null ],
			[ INITIALIZED_OPTION, [ 'post', 'sco_book' ] ],
			[ OPTION, [ 'post', 'sco_book' ] ],
		] );
		posts = await createPosts( 'sco_book', [
			{ post_title: 'Pack Alpha', post_status: 'publish' },
			{ post_title: 'Pack Bravo', post_status: 'publish' },
		] );
		loopPage = await createPost( 'page', {
			post_title: 'Pack loop',
			post_status: 'publish',
			post_content:
				'<!-- wp:query {"queryId":7,"query":{"postType":"post","orderBy":"date","inherit":false}} --><div class="wp-block-query"><!-- wp:post-template --><!-- wp:post-title /--><!-- /wp:post-template --></div><!-- /wp:query -->',
		} );
		posts.push( loopPage );
		[ , { size: logSize } ] = await runFixtures( [ PACK, { op: 'read_debug_log' } ] );
	} );

	test.afterEach( async () => {
		await runFixture( 'remove_language_pack' );
		await deletePosts( posts );
		// Taking the post types out starts a pausa dell'ordinamento, so its record goes last.
		await restoreOptions( [ INITIALIZED_OPTION, OPTION, PAUSES_OPTION ].map( ( name ) => [ name, saved[ name ] ] ) );
	} );

	/**
	 * Returns what was logged since the test began.
	 *
	 * @return {Promise<string>}
	 */
	async function logged() {
		return ( await runFixture( 'read_debug_log', { from: logSize } ) ).text;
	}

	test( 'PHP and JavaScript strings are translated, none of them too early', async ( { page } ) => {
		await page.goto( '/' );
		await expect( page.locator( 'html' ) ).toHaveAttribute( 'lang', 'it-IT' );

		await page.goto( SETTINGS_URL );
		await expect( page.locator( '.wrap h1' ) ).toHaveText( 'Impostazioni di ordinamento' );

		// The Pagina Ordina: PHP strings, those of its script, and the answer of admin-ajax.php.
		await page.goto( BOOKS_URL );
		await expect( page.locator( '#sortline-title' ) ).toHaveText( 'Ordina Books' );
		await page.locator( '#sortline-list > li.sortline-item' ).first().locator( '.sortline-move-down' ).click();
		await expect( page.locator( '#a11y-speak-polite' ) ).toContainText( /Spostato in posizione 2 di \d+\./ );
		await page.getByRole( 'button', { name: 'Salva ordine', exact: true } ).click();
		await expect( page.locator( '#sortline-notice' ) ).toHaveText( 'Ordine salvato.' );

		// The toggle of the Query Loop block, in the block editor.
		await page.goto( `/wp-admin/post.php?post=${ loopPage }&action=edit` );
		await page.waitForFunction( () => window.wp?.data?.select( 'core/block-editor' ).getBlocks().length > 0 );
		await page.evaluate( () => {
			const { dispatch, select } = window.wp.data;
			dispatch( 'core/preferences' ).set( 'core/edit-post', 'welcomeGuide', false );
			dispatch( 'core/block-editor' ).selectBlock( select( 'core/block-editor' ).getBlocks()[ 0 ].clientId );
			dispatch( 'core/interface' ).enableComplementaryArea( 'core', 'edit-post/block' );
		} );
		await expect( page.getByRole( 'checkbox', { name: 'Ordine manuale' } ) ).toBeVisible();

		const log = await logged();
		expect( log ).not.toMatch( CORE_NOTICE );
		expect( log ).not.toMatch( FIXTURES_LINE );
	} );

	test( 'a string translated too early would be noticed', async ( { page, request } ) => {
		const generator = ( await ( await request.get( '/' ) ).text() ).match( /content="WordPress (\d+)\.(\d+)/ );
		expect( generator ).not.toBeNull();
		const [ , major, minor ] = /** @type {RegExpMatchArray} */ ( generator ).map( Number );
		expect( await logged() ).not.toMatch( FIXTURES_LINE );

		await page.setExtraHTTPHeaders( { 'X-Sortline-Fixtures-Translate-Early': '1' } );
		await page.goto( '/' );

		const log = await logged();
		expect( log ).toMatch( FIXTURES_LINE );
		// WordPress has this notice since 6.7.
		if ( major * 100 + minor >= 607 ) {
			expect( log ).toMatch( CORE_NOTICE );
		} else {
			expect( log ).not.toMatch( CORE_NOTICE );
		}
	} );
} );

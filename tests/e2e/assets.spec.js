// @ts-check
const { test, expect } = require( '@playwright/test' );
const { readOptions, restoreOptions } = require( './utils/options' );
const { createPost, deletePosts } = require( './utils/posts' );

const OPTION = 'sortline_post_types';
const INITIALIZED_OPTION = 'sortline_initialized_post_types';
const PAUSES_OPTION = 'sortline_paused_post_types';

const REORDER_ASSETS = [ 'css/reorder.css', 'js/reorder.js' ];
const EDITOR_ASSETS = [ 'js/query-loop.js' ];

test.describe( 'Plugin assets', () => {
	/** @type {Record<string, any>} */
	let saved = {};
	/** @type {number[]} */
	let posts = [];

	test.beforeEach( async () => {
		saved = await readOptions( [ PAUSES_OPTION, INITIALIZED_OPTION, OPTION ] );
		// Marked as initialized, so the site's posts keep their menu_order.
		await restoreOptions( [
			[ PAUSES_OPTION, null ],
			[ INITIALIZED_OPTION, [ 'post', 'sco_book' ] ],
			[ OPTION, [ 'post', 'sco_book' ] ],
		] );
		posts = [
			await createPost( 'post', { post_title: 'Assets post', post_status: 'publish' } ),
			await createPost( 'sco_book', { post_title: 'Assets book', post_status: 'publish' } ),
		];
	} );

	test.afterEach( async () => {
		await deletePosts( posts );
		// Taking the post types out starts a pausa dell'ordinamento, so its record goes last.
		await restoreOptions( [ INITIALIZED_OPTION, OPTION, PAUSES_OPTION ].map( ( name ) => [ name, saved[ name ] ] ) );
	} );

	test( 'are loaded by the Pagina Ordina and the block editor, each its own, and by no other screen', async ( { page } ) => {
		const [ post, book ] = posts;
		/** @type {Array<[string, string[]]>} */
		const screens = [
			[ '/wp-admin/edit.php?post_type=sco_book&page=sortline-reorder-sco_book', REORDER_ASSETS ],
			[ '/wp-admin/edit.php?page=sortline-reorder-post', REORDER_ASSETS ],
			[ `/wp-admin/post.php?post=${ post }&action=edit`, EDITOR_ASSETS ],
			// Books open in the classic editor.
			[ `/wp-admin/post.php?post=${ book }&action=edit`, [] ],
			[ '/wp-admin/', [] ],
			[ '/wp-admin/plugins.php', [] ],
			[ '/wp-admin/edit.php', [] ],
			[ '/wp-admin/edit.php?post_type=sco_book', [] ],
			[ '/wp-admin/tools.php?page=sortline', [] ],
			[ '/wp-admin/options-general.php', [] ],
			[ '/', [] ],
			[ `/?p=${ post }`, [] ],
		];

		/** @type {Set<string>} */
		const loaded = new Set();
		page.on( 'request', ( request ) => {
			const asset = request.url().match( /\/plugins\/sortline\/assets\/([^?]+)/ );
			if ( asset ) {
				loaded.add( asset[ 1 ] );
			}
		} );

		for ( const [ url, assets ] of screens ) {
			loaded.clear();
			const response = await page.goto( url );
			expect( response?.status(), url ).toBe( 200 );
			expect( [ ...loaded ].sort(), url ).toEqual( assets );
		}
	} );
} );

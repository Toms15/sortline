// @ts-check
const { execFileSync } = require( 'node:child_process' );
const fs = require( 'node:fs' );
const path = require( 'node:path' );
const { test, expect } = require( '@playwright/test' );
const { runFixture, runFixtures } = require( './utils/fixtures' );
const { readOptions, restoreOptions } = require( './utils/options' );
const {
	BUILD_DIR,
	ROOT,
	ZIP,
	ZIP_INSTALL_DIR,
	ZIP_INSTALL_ROW,
	activateUploadedZip,
	build,
	installZipThroughAdmin,
	removeZipInstall,
	uploadZipThroughAdmin,
} = require( './utils/zip-install' );

// Longest the activation may take on a site that never had the plugin, from the click to the
// "Plugin activated." notice. It takes about a second: the rest is room for a slow CI runner.
const ACTIVATION_LIMIT = 10_000;

// Longest the cleanup waits for an activation that went over the limit to end on the server.
const PENDING_ACTIVATION_CAP = 100_000;

// Top-level entries the distributable plugin may contain.
const SHIPPED_ENTRIES = [ 'sortline.php', 'uninstall.php', 'readme.txt', 'includes', 'assets' ];

// Translation files, by the names WordPress gives them. The JSON ones hold a script's strings:
// <text domain>-<locale>-<script hash or handle>.json.
const TRANSLATION_FILE = /\.(po|mo|pot|l10n\.php)$|(^|\/)sortline-[a-z]{2,3}(_[A-Za-z0-9_]+)?-[^/]+\.json$/;

/**
 * Lists the files under a directory, relative to it, sorted.
 *
 * @param {string} dir
 * @return {string[]}
 */
function listFiles( dir ) {
	return fs
		.readdirSync( dir, { recursive: true, withFileTypes: true } )
		.filter( ( entry ) => entry.isFile() )
		.map( ( entry ) => path.relative( dir, path.join( entry.parentPath, entry.name ) ) )
		.sort();
}

/**
 * Lists the files git tracks, relative to the repository root.
 *
 * @return {string[]}
 */
function trackedFiles() {
	return execFileSync( 'git', [ 'ls-files', '-z' ], { cwd: ROOT, encoding: 'utf8' } )
		.split( '\0' )
		.filter( Boolean );
}

/**
 * Returns what an admin screen shows besides its own content: the text printed around it,
 * outside any notice too, and the notices. WordPress's update nag is left out.
 *
 * @param {import('@playwright/test').Page} page
 * @return {Promise<string[]>}
 */
async function textAroundScreen( page ) {
	const printed = await page.locator( '#wpbody-content' ).evaluate( ( content ) =>
		Array.from( content.childNodes )
			.filter( ( node ) => ! ( node instanceof Element && node.matches( 'script, style, #screen-meta, #screen-meta-links, .wrap, .notice, .update-nag' ) ) )
			.map( ( node ) => node.textContent?.trim() ?? '' )
			.filter( Boolean )
	);
	const notices = await page.locator( '#wpbody-content .notice:not(.inline, .update-nag) > p' ).filter( { visible: true } ).allInnerTexts();
	return [ ...printed, ...notices ];
}

test.describe( 'Distributable package', () => {
	test( 'npm run build ships the main file, uninstall.php, readme.txt and includes/ and nothing else', () => {
		build();

		const entries = fs.readdirSync( BUILD_DIR ).sort();
		expect( entries ).toEqual( expect.arrayContaining( [ 'includes', 'readme.txt', 'sortline.php', 'uninstall.php' ] ) );
		for ( const entry of entries ) {
			expect( SHIPPED_ENTRIES, `unexpected "${ entry }" in the build` ).toContain( entry );
		}

		// Every file in the build is a tracked file, copied as it is in the working tree.
		const tracked = trackedFiles();
		const files = listFiles( BUILD_DIR );
		expect( files ).toContain( 'includes/settings.php' );
		expect( files ).toContain( 'assets/css/reorder.css' );
		expect( files ).toContain( 'assets/js/reorder.js' );
		for ( const file of files ) {
			expect( tracked ).toContain( file );
			expect( fs.readFileSync( path.join( BUILD_DIR, file ) ) ).toEqual( fs.readFileSync( path.join( ROOT, file ) ) );
		}

		// And every tracked file that belongs to the plugin is in the build.
		const shipped = tracked.filter( ( file ) => SHIPPED_ENTRIES.includes( file.split( '/' )[ 0 ] ) );
		expect( files ).toEqual( shipped.sort() );
	} );

	test( 'leaves out tests, tooling, internal docs, .env files and untracked files', () => {
		const probes = [ 'includes/untracked-probe.php', '.env.build-probe' ].map( ( file ) => path.join( ROOT, file ) );
		try {
			for ( const probe of probes ) {
				fs.writeFileSync( probe, 'probe\n' );
			}
			build();
		} finally {
			for ( const probe of probes ) {
				fs.rmSync( probe, { force: true } );
			}
		}

		const files = listFiles( BUILD_DIR );
		expect( files ).not.toContain( 'includes/untracked-probe.php' );
		expect( files ).not.toContain( '.env.build-probe' );

		const forbidden = [
			/^tests\//,
			/^bin\//,
			/^docs\//,
			/^vendor\//,
			/^node_modules\//,
			/^\.github\//,
			/^\.wordpress-org\//,
			/^(artifacts|test-results|playwright-report|build)\//,
			/^\.env/,
			/^\.wp-env/,
			/^(CLAUDE|CODING_STANDARDS|GLOSSARY|README)\.md$/,
			/^(composer\.(json|lock)|package(-lock)?\.json)$/,
			/^(phpcs|phpunit)\.xml(\.dist)?$/,
			/^playwright\.config\./,
			/^lefthook(-local)?\.yml$/,
			/^\.(gitignore|distignore|pcpignore|phpcs-cache|phpunit\.result\.cache)$/,
		];
		for ( const file of files ) {
			for ( const pattern of forbidden ) {
				expect( file, `"${ file }" must not ship` ).not.toMatch( pattern );
			}
		}
	} );

	test( 'neither the repository nor the package holds translation files: they come from translate.wordpress.org', () => {
		for ( const name of [ 'sortline.pot', 'sortline-it_IT.po', 'sortline-it_IT.mo', 'sortline-it_IT.l10n.php', 'sortline-it_IT-1e1c0896c787f2588cae8075e8d28190.json' ] ) {
			expect( `languages/${ name }` ).toMatch( TRANSLATION_FILE );
		}

		build( [ '--zip' ] );
		const zipped = execFileSync( 'unzip', [ '-Z1', ZIP ], { encoding: 'utf8' } ).trim().split( '\n' );
		expect( zipped ).toContain( 'sortline/sortline.php' );
		const files = [ ...trackedFiles(), ...listFiles( BUILD_DIR ), ...zipped ];
		expect( files.filter( ( file ) => TRANSLATION_FILE.test( file ) ) ).toEqual( [] );
	} );

	test( 'nothing in the code, the tests or the build carries the name used before Sortline', () => {
		build();

		// Any spelling of the previous name: slug, snake case, namespace, constant, title, camel case.
		const previousName = /simple[-_ ]?content[-_ ]?order/i;
		// ADR 0004 records the previous name on purpose.
		const history = /^docs\/adr\/0004-rinomina-in-sortline\.md$/;

		const sources = trackedFiles()
			.filter( ( file ) => ! history.test( file ) && fs.existsSync( path.join( ROOT, file ) ) )
			.map( ( file ) => ( { label: file, file: path.join( ROOT, file ) } ) );
		const shipped = listFiles( BUILD_DIR ).map( ( file ) => ( {
			label: `build/sortline/${ file }`,
			file: path.join( BUILD_DIR, file ),
		} ) );
		expect( shipped.map( ( { label } ) => label ) ).toContain( 'build/sortline/sortline.php' );

		const residues = [ ...sources, ...shipped ].filter(
			( { label, file } ) => previousName.test( label ) || previousName.test( fs.readFileSync( file, 'latin1' ) )
		);
		expect( residues.map( ( { label } ) => label ) ).toEqual( [] );
	} );

	test( 'leaves the WordPress.org screenshots, icon and banners out of the build and the zip', () => {
		build( [ '--zip' ] );

		// They are committed, so only .distignore keeps them out.
		const assets = trackedFiles().filter( ( file ) => file.startsWith( '.wordpress-org/' ) );
		expect( assets ).toEqual(
			expect.arrayContaining(
				[
					...[ 1, 2, 3, 4 ].map( ( n ) => `screenshot-${ n }.png` ),
					'icon-128x128.png',
					'icon-256x256.png',
					'banner-772x250.png',
					'banner-1544x500.png',
				].map( ( name ) => `.wordpress-org/${ name }` )
			)
		);

		const names = new Set( assets.map( ( file ) => path.basename( file ) ) );
		const built = listFiles( BUILD_DIR );
		const zipped = execFileSync( 'unzip', [ '-Z1', ZIP ], { encoding: 'utf8' } ).trim().split( '\n' );
		for ( const file of [ ...built, ...zipped ] ) {
			expect( file, `"${ file }" must not ship` ).not.toMatch( /(^|\/)\.wordpress-org(\/|$)/ );
			expect( names.has( path.basename( file ) ), `"${ file }" must not ship` ).toBe( false );
		}
	} );

	test( 'build/ and zip files are not tracked by git', () => {
		build( [ '--zip' ] );

		const ignored = execFileSync(
			'git',
			[ 'check-ignore', 'build/sortline/sortline.php', 'build/sortline.zip', 'other.zip' ],
			{ cwd: ROOT, encoding: 'utf8' }
		)
			.trim()
			.split( '\n' );
		expect( ignored ).toHaveLength( 3 );

		expect( trackedFiles().filter( ( file ) => file.startsWith( 'build/' ) || file.endsWith( '.zip' ) ) ).toEqual( [] );
	} );

	test.describe( 'zip', () => {
		test.beforeEach( removeZipInstall );
		test.afterEach( removeZipInstall );

		test( 'npm run zip packs sortline/ at the root, installs from Plugins > Add New and activates', async ( {
			page,
		} ) => {
			build( [ '--zip' ] );

			const entries = execFileSync( 'unzip', [ '-Z1', ZIP ], { encoding: 'utf8' } ).trim().split( '\n' );
			for ( const entry of entries ) {
				expect( entry ).toMatch( /^sortline\// );
			}
			const zippedFiles = entries
				.filter( ( entry ) => ! entry.endsWith( '/' ) )
				.map( ( entry ) => entry.replace( /^sortline\//, '' ) )
				.sort();
			expect( zippedFiles ).toEqual( listFiles( BUILD_DIR ) );

			await installZipThroughAdmin( page );

			const row = page.locator( ZIP_INSTALL_ROW );
			await expect( row ).toHaveClass( /\bactive\b/ );
			await expect( row.locator( '.plugin-title strong' ) ).toHaveText( 'Sortline' );
			const body = await page.locator( 'body' ).innerText();
			expect( body ).not.toMatch( /(Fatal error|Parse error|Warning|Notice|Deprecated):\s/ );
		} );

		test( 'activates in a few seconds on a site without any sortline option, with no output, logged error or HTTP request', async ( {
			page,
		} ) => {
			// Room for the upload and for the cleanup to wait for an activation that hangs.
			test.setTimeout( PENDING_ACTIVATION_CAP + 80_000 );
			build( [ '--zip' ] );

			const names = await runFixture( 'list_options', { prefix: 'sortline' } );
			const saved = await readOptions( names );
			/** @type {Promise<any>} */
			let activation = Promise.resolve();
			page.on( 'request', ( request ) => {
				if ( request.url().includes( 'plugins.php?action=activate' ) ) {
					activation = request.response().catch( () => null );
				}
			} );
			try {
				await uploadZipThroughAdmin( page );

				// No copy of the plugin is active now, so nothing writes its options again. Those of
				// the fixtures go too: the name of the zip's folder was only needed by the upload.
				const left = await runFixture( 'list_options', { prefix: 'sortline' } );
				await restoreOptions( left.map( ( /** @type {string} */ name ) => [ name, null ] ) );
				const [ , options, { size } ] = await runFixtures( [
					// With no record of the last check, WordPress looks for updates on the plugin screens.
					{ op: 'restore_option', name: '_site_transient_update_plugins', value: null },
					{ op: 'list_options', prefix: 'sortline' },
					{ op: 'read_debug_log' },
					{ op: 'take_http_requests' },
				] );
				expect( options ).toEqual( [] );

				await page.setExtraHTTPHeaders( { 'X-Sortline-Fixtures-Record-Http': '1' } );
				const start = Date.now();
				await activateUploadedZip( page, ACTIVATION_LIMIT );
				expect( Date.now() - start, 'milliseconds the activation took' ).toBeLessThan( ACTIVATION_LIMIT );
				await page.setExtraHTTPHeaders( {} );

				await expect( page.locator( ZIP_INSTALL_ROW ) ).toHaveClass( /\bactive\b/ );
				const body = await page.locator( 'body' ).innerText();
				expect( body ).not.toMatch( /(Fatal error|Parse error|Warning|Notice|Deprecated):\s/ );
				expect( await textAroundScreen( page ) ).toEqual( [ 'Plugin activated.' ] );

				const [ log, requests ] = await runFixtures( [ { op: 'read_debug_log', from: size }, { op: 'take_http_requests' } ] );
				expect( log.text ).toBe( '' );
				// WordPress's own check for updates: proof that requests are recorded.
				expect( requests ).not.toEqual( [] );
				expect( requests.filter( ( /** @type {{ by_plugin: boolean }} */ request ) => request.by_plugin ) ).toEqual( [] );
			} finally {
				// An activation still running would write its old list of active plugins over the
				// one left by the cleanup.
				await Promise.race( [ activation, new Promise( ( resolve ) => setTimeout( resolve, PENDING_ACTIVATION_CAP ).unref() ) ] );

				// Put the options back while no copy of the plugin is active, so none reacts to them.
				await runFixtures( [ { op: 'deactivate_plugin', plugin: `${ ZIP_INSTALL_DIR }/sortline.php` } ] );
				const created = await runFixture( 'list_options', { prefix: 'sortline' } );
				await restoreOptions( [ ...created.map( ( /** @type {string} */ name ) => [ name, null ] ), ...Object.entries( saved ) ] );
			}
		} );
	} );
} );

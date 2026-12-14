<?php
/**
 * Smoke tests for the plugin bootstrap.
 *
 * @package Sortline
 */

namespace Sortline\Tests;

use WP_UnitTestCase;

/**
 * The plugin loads, declares its headers and survives activation cycles.
 */
class PluginTest extends WP_UnitTestCase {

	/**
	 * Plugin basename as WordPress sees it.
	 */
	private const BASENAME = 'sortline/sortline.php';

	/**
	 * The main file is loaded, with the files it requires.
	 */
	public function test_plugin_is_loaded(): void {
		$this->assertSame( '1.0.0', \Sortline\VERSION );
		$this->assertTrue( function_exists( 'Sortline\get_sortable_post_types' ) );
	}

	/**
	 * The header declares what wordpress.org requires.
	 */
	public function test_plugin_header(): void {
		$data = get_file_data(
			\Sortline\PLUGIN_FILE,
			array(
				'Name'        => 'Plugin Name',
				'Version'     => 'Version',
				'Description' => 'Description',
				'Author'      => 'Author',
				'AuthorURI'   => 'Author URI',
				'PluginURI'   => 'Plugin URI',
				'TextDomain'  => 'Text Domain',
				'RequiresWP'  => 'Requires at least',
				'RequiresPHP' => 'Requires PHP',
				'License'     => 'License',
			)
		);

		$this->assertSame( 'Sortline', $data['Name'] );
		$this->assertSame( '1.0.0', $data['Version'] );
		$this->assertSame( 'Drag and drop manual order for posts and custom post types', $data['Description'] );
		$this->assertSame( 'Tommaso Costantini', $data['Author'] );
		$this->assertSame( 'https://github.com/Toms15', $data['AuthorURI'] );
		$this->assertSame( '', $data['PluginURI'] );
		$this->assertSame( 'sortline', $data['TextDomain'] );
		$this->assertSame( '6.5', $data['RequiresWP'] );
		$this->assertSame( '8.1', $data['RequiresPHP'] );
		$this->assertSame( 'GPLv2 or later', $data['License'] );
	}

	/**
	 * Activation and deactivation hooks run without errors or output.
	 *
	 * The main file is already loaded by the bootstrap, so this covers the core
	 * activation cycle only; loading the file on activation is covered by Playwright.
	 */
	public function test_activation_cycle_is_clean(): void {
		$this->assertFileExists( WP_PLUGIN_DIR . '/' . self::BASENAME );

		deactivate_plugins( self::BASENAME, true );
		$this->assertFalse( is_plugin_active( self::BASENAME ) );

		ob_start();
		$result = activate_plugin( self::BASENAME );
		$output = ob_get_clean();

		$this->assertNull( $result );
		$this->assertSame( '', $output );
		$this->assertTrue( is_plugin_active( self::BASENAME ) );

		ob_start();
		deactivate_plugins( self::BASENAME );
		$output = ob_get_clean();

		$this->assertSame( '', $output );
		$this->assertFalse( is_plugin_active( self::BASENAME ) );
	}
}

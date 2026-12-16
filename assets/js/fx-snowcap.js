/**
 * Init FX Engine — Snow Cap.
 *
 * Piles realistic snow on top of featured images or any element matching a CSS
 * selector. The snow itself is static SVG + CSS (assets/css/fx-snowcap.css); this
 * script only attaches it:
 * - <img> elements cannot hold children, so their snow lives in the nearest block
 *   parent and is aligned with the image's top edge (and kept aligned on resize).
 * - Hosts that are `position: static` become `relative`, and `overflow: hidden`
 *   becomes `visible` so the snow is not clipped. Everything is restored on stop().
 * - Narrow elements get a smaller snow layer so the two corner clumps never overlap.
 * - Elements added later (AJAX, infinite scroll) are picked up automatically.
 * - Starts when the browser is idle after "load"; optional sparkles; hidden on small
 *   screens and sparkles kept still for "reduce motion" when asked to.
 *
 * API: window.initFxSnowcap.start( config ) / stop() / apply( target, config ) /
 *      remove( target ) / isRunning()
 */
( function ( window, document ) {
	'use strict';

	if ( window.initFxSnowcap ) {
		return;
	}

	var ON_ATTR = 'data-fx-snowcap';
	var CAP_CLASS = 'init-fx-snowcap';
	var SPARKLE_CLASS = 'init-fx-snowcap__sparkle';
	var DEFAULT_SELECTOR = '.wp-post-image';
	var DEFAULT_SIZE = 27;
	var MIN_SIZE = 12;
	var MAX_SIZE = 90;
	var TILE_RATIO = 20; // Width ÷ height of the thin-film tile (real-mid.svg).
	var FIT_WIDTH = 7.2; // Width (× size) the two corner clumps need side by side.
	var SPARKLE_BAND = [ 8, 48 ]; // Where sparkles may appear (% of the layer height).
	var SKIP_TAGS = /^(AREA|BASE|BR|COL|EMBED|HR|INPUT|LINK|META|PARAM|SOURCE|TRACK|WBR|CANVAS|VIDEO|IFRAME|SELECT|TEXTAREA|SVG)$/;

	var state = {
		cfg: null,
		records: [],
		running: false,
		mutations: null,
		resizes: null,
		scanTimer: 0,
	};

	function num( value, min, max, fallback ) {
		value = Number( value );
		return isFinite( value ) && value !== 0 ? Math.max( min, Math.min( max, value ) ) : fallback;
	}

	function rand( min, max ) {
		return Math.random() * ( max - min ) + min;
	}

	function prefersReducedMotion() {
		return !! ( window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches );
	}

	function isSmallScreen() {
		return !! ( window.matchMedia && window.matchMedia( '(max-width: 767px)' ).matches );
	}

	function normalize( cfg ) {
		cfg = cfg || {};
		return {
			selector: typeof cfg.selector === 'string' && cfg.selector.trim() ? cfg.selector.trim() : DEFAULT_SELECTOR,
			size: num( cfg.size, MIN_SIZE, MAX_SIZE, DEFAULT_SIZE ),
			sparkle: !! cfg.sparkle,
			shadow: cfg.shadow !== false,
			hideMobile: !! cfg.hideMobile,
			reducedMotion: cfg.reducedMotion !== false,
		};
	}

	function findRecord( el ) {
		var i;
		for ( i = 0; i < state.records.length; i++ ) {
			if ( state.records[ i ].el === el ) {
				return state.records[ i ];
			}
		}
		return null;
	}

	// Largest size at which the two corner clumps still fit in `width`.
	function fitSize( size, width ) {
		if ( ! width ) {
			return size;
		}
		return Math.max( MIN_SIZE, Math.min( size, Math.floor( ( width / FIT_WIDTH ) * 0.98 ) ) );
	}

	// The nearest ancestor that generates a box (inline parents cannot anchor the snow).
	function findHost( el ) {
		var host = el.tagName === 'IMG' ? el.parentElement : el;
		var display;

		while ( host && host !== document.body ) {
			display = window.getComputedStyle( host ).display;
			if ( display !== 'inline' && display !== 'contents' ) {
				break;
			}
			host = host.parentElement;
		}

		return host;
	}

	// Position the snow over an image and fit it to the element's width.
	function layout( rec ) {
		var el = rec.el;
		var host = rec.host;
		var style = rec.cap.style;
		var width = el.offsetWidth;
		var x = 0;
		var y = 0;
		var box;
		var hostBox;

		if ( rec.img ) {
			if ( el.offsetParent === host ) {
				x = el.offsetLeft;
				y = el.offsetTop;
			} else {
				box = el.getBoundingClientRect();
				hostBox = host.getBoundingClientRect();
				x = box.left - hostBox.left - host.clientLeft + host.scrollLeft;
				y = box.top - hostBox.top - host.clientTop + host.scrollTop;
			}
			style.setProperty( '--fx-sc-x', Math.round( x ) + 'px' );
			style.setProperty( '--fx-sc-y', Math.round( y ) + 'px' );
			style.setProperty( '--fx-sc-w', width + 'px' );
		}

		if ( width > 0 ) {
			style.setProperty( '--fx-sc-size', fitSize( rec.size, width ) + 'px' );
		}
	}

	function onResize() {
		state.records.forEach( layout );
	}

	function addSparkles( cap, size, width ) {
		var count = Math.max( 3, Math.min( 12, Math.round( ( width || 300 ) / 90 ) ) );
		var i;
		var star;

		cap.style.setProperty( '--fx-sc-sp', Math.round( size * 0.26 ) + 'px' );

		for ( i = 0; i < count; i++ ) {
			star = document.createElement( 'i' );
			star.className = SPARKLE_CLASS;
			star.style.left = ( ( ( i + rand( 0.15, 0.85 ) ) / count ) * 100 ).toFixed( 1 ) + '%';
			star.style.top = rand( SPARKLE_BAND[ 0 ], SPARKLE_BAND[ 1 ] ).toFixed( 0 ) + '%';
			star.style.setProperty( '--fx-sc-delay', rand( 0, 3 ).toFixed( 2 ) + 's' );
			star.style.setProperty( '--fx-sc-dur', rand( 2.2, 4 ).toFixed( 2 ) + 's' );
			cap.appendChild( star );
		}
	}

	function attach( el, cfg, forceMotion ) {
		if ( ! el || el.nodeType !== 1 || findRecord( el ) || el.classList.contains( CAP_CLASS ) ) {
			return;
		}

		var img = el.tagName === 'IMG';
		if ( ! img && SKIP_TAGS.test( el.tagName.toUpperCase() ) ) {
			return;
		}

		var host = findHost( el );
		if ( ! host ) {
			return;
		}

		var computed = window.getComputedStyle( host );
		var rec = {
			el: el,
			host: host,
			img: img,
			size: cfg.size,
			cap: null,
			prevPosition: null,
			prevOverflow: null,
		};

		// The snow is absolutely positioned, so its host must be a positioned box.
		if ( computed.position === 'static' ) {
			rec.prevPosition = host.style.position;
			host.style.position = 'relative';
		}

		// overflow: hidden would clip the part of the snow that sits above the element.
		if ( computed.overflowX === 'hidden' || computed.overflowX === 'clip' || computed.overflowY === 'hidden' || computed.overflowY === 'clip' ) {
			rec.prevOverflow = [ host.style.overflowX, host.style.overflowY ];
			host.style.overflowX = 'visible';
			host.style.overflowY = 'visible';
		}

		var cap = document.createElement( 'span' );
		cap.className = CAP_CLASS + ( cfg.shadow ? '' : ' ' + CAP_CLASS + '--flat' );
		cap.setAttribute( 'aria-hidden', 'true' );
		cap.style.setProperty( '--fx-sc-size', cfg.size + 'px' );
		// Whole pixels keep the film tile on the pixel grid.
		cap.style.setProperty( '--fx-sc-offset', Math.round( rand( 0, cfg.size * TILE_RATIO ) ) + 'px' );
		if ( Math.random() < 0.5 ) {
			cap.style.setProperty( '--fx-sc-flip', '-1' );
		}

		if ( cfg.sparkle && ( forceMotion || ! ( cfg.reducedMotion && prefersReducedMotion() ) ) ) {
			addSparkles( cap, cfg.size, el.offsetWidth );
		}

		host.appendChild( cap );
		rec.cap = cap;
		el.setAttribute( ON_ATTR, '1' );
		state.records.push( rec );

		layout( rec );

		if ( 'ResizeObserver' in window ) {
			if ( ! state.resizes ) {
				state.resizes = new window.ResizeObserver( onResize );
			}
			state.resizes.observe( el );
			if ( host !== el ) {
				state.resizes.observe( host );
			}
		}
	}

	function detach( rec ) {
		var index = state.records.indexOf( rec );

		if ( index !== -1 ) {
			state.records.splice( index, 1 );
		}

		if ( state.resizes ) {
			state.resizes.unobserve( rec.el );
			if ( rec.host !== rec.el ) {
				state.resizes.unobserve( rec.host );
			}
		}

		if ( rec.cap && rec.cap.parentNode ) {
			rec.cap.parentNode.removeChild( rec.cap );
		}
		if ( rec.prevPosition !== null ) {
			rec.host.style.position = rec.prevPosition;
		}
		if ( rec.prevOverflow ) {
			rec.host.style.overflowX = rec.prevOverflow[ 0 ];
			rec.host.style.overflowY = rec.prevOverflow[ 1 ];
		}
		rec.el.removeAttribute( ON_ATTR );
	}

	function query( selector ) {
		try {
			return Array.prototype.slice.call( document.querySelectorAll( selector ) );
		} catch ( e ) {
			return []; // Invalid selector.
		}
	}

	function scan() {
		state.scanTimer = 0;
		if ( ! state.running ) {
			return;
		}

		// Drop snow whose element was removed from the page or whose snow was wiped out.
		state.records.slice().forEach( function ( rec ) {
			if ( ! document.body.contains( rec.el ) || rec.cap.parentNode !== rec.host ) {
				detach( rec );
			}
		} );

		query( state.cfg.selector ).forEach( function ( el ) {
			attach( el, state.cfg, false );
		} );
	}

	function queueScan() {
		if ( ! state.scanTimer ) {
			state.scanTimer = window.setTimeout( scan, 100 );
		}
	}

	function onMutations( list ) {
		var i;
		var j;
		var node;

		for ( i = 0; i < list.length; i++ ) {
			for ( j = 0; j < list[ i ].addedNodes.length; j++ ) {
				node = list[ i ].addedNodes[ j ];
				// Ignore the nodes this script adds itself.
				if ( node.nodeType === 1 && ! node.classList.contains( CAP_CLASS ) && ! node.classList.contains( SPARKLE_CLASS ) ) {
					queueScan();
					return;
				}
			}
		}
	}

	function stop() {
		state.running = false;
		window.clearTimeout( state.scanTimer );
		state.scanTimer = 0;

		if ( state.mutations ) {
			state.mutations.disconnect();
			state.mutations = null;
		}

		state.records.slice().forEach( detach );

		if ( state.resizes ) {
			state.resizes.disconnect();
			state.resizes = null;
		}
	}

	function start( config ) {
		stop();

		var cfg = normalize( config );
		if ( cfg.hideMobile && isSmallScreen() ) {
			return false;
		}

		state.cfg = cfg;
		state.running = true;
		scan();

		if ( 'MutationObserver' in window && document.body ) {
			state.mutations = new window.MutationObserver( onMutations );
			state.mutations.observe( document.body, { childList: true, subtree: true } );
		}

		return true;
	}

	function resolve( target ) {
		return typeof target === 'string' ? query( target ) : [ target ];
	}

	// Put snow on specific element(s) right away — used by the settings page preview.
	function apply( target, config ) {
		var cfg = normalize( config );
		var count = 0;

		resolve( target ).forEach( function ( el ) {
			if ( el && el.nodeType === 1 && ! findRecord( el ) ) {
				attach( el, cfg, true );
				count++;
			}
		} );

		return count;
	}

	function remove( target ) {
		resolve( target ).forEach( function ( el ) {
			var rec = findRecord( el );
			if ( rec ) {
				detach( rec );
			}
		} );
	}

	function boot() {
		var cfg = window.INIT_FX && window.INIT_FX.snowcap;
		if ( cfg ) {
			start( cfg );
		}
	}

	function whenIdle( fn ) {
		if ( 'requestIdleCallback' in window ) {
			window.requestIdleCallback( fn, { timeout: 2000 } );
		} else {
			window.setTimeout( fn, 200 );
		}
	}

	window.initFxSnowcap = {
		start: start,
		stop: stop,
		apply: apply,
		remove: remove,
		isRunning: function () {
			return state.running;
		},
	};

	if ( document.readyState === 'complete' ) {
		whenIdle( boot );
	} else {
		window.addEventListener( 'load', function () {
			whenIdle( boot );
		}, { once: true } );
	}
}( window, document ) );

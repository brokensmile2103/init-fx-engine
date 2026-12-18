/**
 * Init FX Engine — Snow Cap.
 *
 * Piles realistic snow on top of featured images or any element matching a CSS
 * selector. Since 2.0.6 every snow layer is a small inline SVG drawn for the element
 * it sits on (no canvas, no library, nothing animated except optional sparkles):
 * - The snow follows the element's real outline: rounded corners (border-radius,
 *   including elliptical and percentage radii) make the snow thin out and slide off
 *   the curve; square corners get a soft overhanging lip that droops over the side.
 * - When the visible corner comes from a wrapper (for example a <figure> or a card
 *   with `overflow: hidden` and `border-radius`), the wrapper's outline is used.
 * - Each layer has its own shape (seeded noise), a cool shaded underside, fine grain
 *   and a soft contact shadow, so a page full of images does not look copy-pasted.
 * - The theme's styles are never changed. If a wrapper would clip the snow, the snow
 *   is placed just outside that wrapper; if that is not safe (sliders, scroll boxes,
 *   transformed or sticky wrappers) the snow is tucked inside the top edge instead.
 * - Follows resizes, late-loaded elements (AJAX, infinite scroll), inner scrolling
 *   and CSS transitions or animations (hover lifts, zooms, slide changes).
 * - Starts when the browser is idle after "load"; hidden on small screens and
 *   sparkles left out for "reduce motion" when asked to.
 *
 * Colours can be tuned from a theme with CSS custom properties on .init-fx-snowcap
 * (see assets/css/fx-snowcap.css).
 *
 * API: window.initFxSnowcap.start( config ) / stop() / apply( target, config ) /
 *      remove( target ) / refresh() / isRunning()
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
	var MIN_SIZE = 10;
	var MAX_SIZE = 90;
	var MIN_WIDTH = 40; // Narrower elements get no snow.
	var MAX_ESCAPES = 4; // How many clipping wrappers the snow may step out of.
	var FOLLOW_MS = 1200; // How long to follow an element after a transition starts.

	// Elements that are never decorated.
	var SKIP_TAGS = /^(AREA|BASE|BR|COL|COLGROUP|HR|INPUT|LINK|META|PARAM|SOURCE|TRACK|WBR|SELECT|TEXTAREA|OPTION|OPTGROUP|SCRIPT|STYLE|TEMPLATE|NOSCRIPT|HTML|HEAD|BODY)$/;
	// Elements that cannot hold the snow layer as a child: it goes into their parent.
	var REPLACED_TAGS = /^(IMG|PICTURE|VIDEO|IFRAME|CANVAS|SVG|OBJECT|EMBED|AUDIO)$/;
	// Parents where a <span> child would be invalid markup.
	var NO_CHILD_TAGS = /^(TABLE|THEAD|TBODY|TFOOT|TR|UL|OL|DL|PICTURE|SVG|MATH|SELECT|DATALIST|OPTGROUP|COLGROUP|FRAMESET|AUDIO|VIDEO|OBJECT|IFRAME|CANVAS)$/;

	var uid = 0;

	var state = {
		cfg: null,
		records: [],
		running: false,
		mutations: null,
		resizes: null,
		scanTimer: 0,
		frame: 0,
		followUntil: 0,
		followFrame: 0,
		listening: false,
	};

	// ------------------------------------------------------------------
	// Helpers
	// ------------------------------------------------------------------

	function num( value, min, max, fallback ) {
		value = Number( value );
		return isFinite( value ) && value !== 0 ? Math.max( min, Math.min( max, value ) ) : fallback;
	}

	function clamp01( value ) {
		return value < 0 ? 0 : value > 1 ? 1 : value;
	}

	function smoothstep( edge0, edge1, x ) {
		var t = clamp01( ( x - edge0 ) / ( edge1 - edge0 ) );
		return t * t * ( 3 - 2 * t );
	}

	function round1( value ) {
		return Math.round( value * 10 ) / 10;
	}

	function now() {
		return window.performance && window.performance.now ? window.performance.now() : Date.now();
	}

	function prefersReducedMotion() {
		return !! ( window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches );
	}

	function isSmallScreen() {
		return !! ( window.matchMedia && window.matchMedia( '(max-width: 767px)' ).matches );
	}

	function tagOf( el ) {
		return String( el.tagName || '' ).toUpperCase();
	}

	// Small seeded PRNG (mulberry32), so a layer keeps its shape across re-draws.
	function rng( seed ) {
		var a = seed >>> 0;
		return function () {
			a = ( a + 0x6d2b79f5 ) | 0;
			var t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
			t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
			return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;
		};
	}

	function hash( i, seed ) {
		var h = ( Math.imul( i, 374761393 ) + Math.imul( seed, 668265263 ) ) | 0;
		h = Math.imul( h ^ ( h >>> 13 ), 1274126177 );
		h ^= h >>> 16;
		return ( h >>> 0 ) / 4294967296;
	}

	// Smooth 1D value noise in 0..1.
	function noise( x, seed ) {
		var i = Math.floor( x );
		var f = x - i;
		var u = f * f * ( 3 - 2 * f );
		return hash( i, seed ) * ( 1 - u ) + hash( i + 1, seed ) * u;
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

	// ------------------------------------------------------------------
	// Reading the page (no writes here)
	// ------------------------------------------------------------------

	function parseLength( value, ref ) {
		var n = parseFloat( value );
		if ( ! isFinite( n ) ) {
			return 0;
		}
		return String( value ).indexOf( '%' ) !== -1 ? ( n * ref ) / 100 : n;
	}

	function parseRadius( value, w, h ) {
		var parts = String( value || '' ).trim().split( /\s+/ );
		return {
			x: Math.max( 0, parseLength( parts[ 0 ], w ) ),
			y: Math.max( 0, parseLength( parts.length > 1 ? parts[ 1 ] : parts[ 0 ], h ) ),
		};
	}

	// Top corner radii of a box, scaled down like the browser does when they overlap.
	function topRadii( cs, w, h, inset ) {
		var tl = parseRadius( cs.borderTopLeftRadius, w, h );
		var tr = parseRadius( cs.borderTopRightRadius, w, h );
		var bl = parseRadius( cs.borderBottomLeftRadius, w, h );
		var br = parseRadius( cs.borderBottomRightRadius, w, h );
		var f = 1;

		if ( tl.x + tr.x > w ) {
			f = Math.min( f, w / ( tl.x + tr.x ) );
		}
		if ( bl.x + br.x > w ) {
			f = Math.min( f, w / ( bl.x + br.x ) );
		}
		if ( tl.y + bl.y > h ) {
			f = Math.min( f, h / ( tl.y + bl.y ) );
		}
		if ( tr.y + br.y > h ) {
			f = Math.min( f, h / ( tr.y + br.y ) );
		}

		inset = inset || { l: 0, t: 0, r: 0 };

		// The padding box (what overflow clips to) has the outer radius minus the border.
		return {
			tl: { x: Math.max( 0, tl.x * f - inset.l ), y: Math.max( 0, tl.y * f - inset.t ) },
			tr: { x: Math.max( 0, tr.x * f - inset.r ), y: Math.max( 0, tr.y * f - inset.t ) },
		};
	}

	function paddingBox( node, cs ) {
		var r = node.getBoundingClientRect();
		var bl = parseFloat( cs.borderLeftWidth ) || 0;
		var bt = parseFloat( cs.borderTopWidth ) || 0;
		var br = parseFloat( cs.borderRightWidth ) || 0;
		var bb = parseFloat( cs.borderBottomWidth ) || 0;

		return {
			l: r.left + bl,
			t: r.top + bt,
			r: r.right - br,
			b: r.bottom - bb,
			w: Math.max( 0, r.width - bl - br ),
			h: Math.max( 0, r.height - bt - bb ),
			ow: r.width,
			oh: r.height,
			border: { l: bl, t: bt, r: br },
		};
	}

	function hasClipPath( cs ) {
		return ( cs.clipPath && cs.clipPath !== 'none' ) || ( cs.maskImage && cs.maskImage !== 'none' ) || ( cs.webkitMaskImage && cs.webkitMaskImage !== 'none' );
	}

	function clipsOverflow( cs ) {
		return cs.overflowX !== 'visible' || cs.overflowY !== 'visible' || /paint|strict|content/.test( cs.contain || '' );
	}

	// A box that actually scrolls (overflow-x: hidden alone also computes overflow-y to auto).
	function isScroller( node, cs ) {
		return ( /auto|scroll/.test( cs.overflowY ) && node.scrollHeight > node.clientHeight + 1 ) ||
			( /auto|scroll/.test( cs.overflowX ) && node.scrollWidth > node.clientWidth + 1 );
	}

	// Whether the box is the containing block of its absolutely positioned children.
	function makesContainingBlock( cs ) {
		return cs.position !== 'static' ||
			( cs.transform && cs.transform !== 'none' ) ||
			( cs.perspective && cs.perspective !== 'none' ) ||
			( cs.filter && cs.filter !== 'none' ) ||
			( cs.backdropFilter && cs.backdropFilter !== 'none' ) ||
			/layout|paint|strict|content/.test( cs.contain || '' ) ||
			/transform|perspective|filter/.test( cs.willChange || '' ) ||
			( cs.containerType && cs.containerType !== 'normal' );
	}

	// Content of this box moves on its own (the snow must stay inside it to follow).
	function movesOnItsOwn( node, cs ) {
		return ( cs.transform && cs.transform !== 'none' ) ||
			cs.position === 'sticky' ||
			cs.position === 'fixed' ||
			isScroller( node, cs ) ||
			/transform/.test( cs.willChange || '' );
	}

	// Nearest box from `node` up that can hold the snow layer as a child.
	function boxHost( node ) {
		var display;

		while ( node && node !== document.body && node !== document.documentElement ) {
			if ( ! NO_CHILD_TAGS.test( tagOf( node ) ) ) {
				display = window.getComputedStyle( node ).display;
				if ( display !== 'inline' && display !== 'contents' && display !== 'none' && display.indexOf( 'table-' ) !== 0 ) {
					return node;
				}
			}
			node = node.parentElement;
		}

		return document.body;
	}

	/*
	 * Walk the ancestors of the element and list the boxes that clip it. For a given
	 * host, mark the ones that would also clip the snow layer (an overflow clip only
	 * applies to absolutely positioned children whose containing block is inside it),
	 * and find the first one that would cut off the snow above the element.
	 */
	function clipChain( el, host, elTop, needTop ) {
		var list = [];
		var cutter = null;
		var moving = false;
		var passedHost = false;
		var reachedCB = false;
		var node = host === el ? el : el.parentElement;
		var cs;
		var clipsCap;
		var box;

		while ( node && node !== document.body && node !== document.documentElement ) {
			cs = window.getComputedStyle( node );

			if ( node === host ) {
				passedHost = true;
			}
			if ( passedHost ) {
				reachedCB = reachedCB || makesContainingBlock( cs );
			}

			if ( ! cutter && node !== el && movesOnItsOwn( node, cs ) ) {
				moving = true;
			}

			if ( clipsOverflow( cs ) || hasClipPath( cs ) ) {
				clipsCap = passedHost && ( hasClipPath( cs ) || reachedCB );
				list.push( {
					node: node,
					cs: cs,
					clipsCap: clipsCap,
				} );

				if ( clipsCap && ! cutter ) {
					box = paddingBox( node, cs );
					if ( elTop - needTop < box.t - 0.5 ) {
						cutter = node;
						// The cutter itself moving (a slider track, a scroll box) also blocks escaping.
						if ( node !== el && movesOnItsOwn( node, cs ) ) {
							moving = true;
						}
					}
				}
			}

			node = node.parentElement;
		}

		return {
			list: list,
			cutter: cutter,
			moving: moving,
		};
	}

	// Choose where the snow layer lives so that nothing clips it, without touching the theme's styles.
	function resolveHost( rec, rect, size ) {
		var el = rec.el;
		var host = boxHost( REPLACED_TAGS.test( tagOf( el ) ) ? el.parentElement : el );
		var needTop = size * 0.8;
		var escapes = 0;
		var chain = clipChain( el, host, rect.top, needTop );

		while ( chain.cutter && ! chain.moving && escapes < MAX_ESCAPES && chain.cutter !== document.body ) {
			host = boxHost( chain.cutter.parentElement );
			chain = clipChain( el, host, rect.top, needTop );
			escapes++;
		}

		rec.host = host;
		rec.clips = chain.list;
	}

	function intersect( a, b ) {
		return {
			l: Math.max( a.l, b.l ),
			t: Math.max( a.t, b.t ),
			r: Math.min( a.r, b.r ),
			b: Math.min( a.b, b.b ),
		};
	}

	function near( a, b ) {
		return Math.abs( a - b ) < 1.5;
	}

	function maxRadius( a, b ) {
		return { x: Math.max( a.x, b.x ), y: Math.max( a.y, b.y ) };
	}

	/*
	 * Measure what the snow should cover: the visible top edge of the element and its
	 * corner radii, plus how much room the clipping boxes leave around it.
	 */
	function measure( rec ) {
		var el = rec.el;
		var cs;
		var r;
		var box;
		var cands;
		var room;
		var i;
		var c;
		var p;
		var radii;
		var tl;
		var tr;
		var size;
		var width;

		if ( ! el.isConnected ) {
			return null;
		}

		r = el.getBoundingClientRect();
		if ( r.width < MIN_WIDTH || r.height < 1 ) {
			return { hidden: true };
		}

		cs = window.getComputedStyle( el );
		if ( cs.visibility === 'hidden' || cs.display === 'none' ) {
			return { hidden: true };
		}

		if ( ! rec.host ) {
			resolveHost( rec, r, rec.size );
		}

		box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
		cands = [ { box: { l: r.left, t: r.top, r: r.right }, radii: topRadii( cs, r.width, r.height ) } ];
		room = { t: Infinity, l: Infinity, r: Infinity };

		// Wrappers that clip the element but not the snow define what is visible.
		for ( i = 0; i < rec.clips.length; i++ ) {
			c = rec.clips[ i ];
			p = paddingBox( c.node, c.cs );

			if ( ! c.clipsCap ) {
				box = intersect( box, p );
			}

			cands.push( { box: p, radii: topRadii( c.cs, p.ow, p.oh, p.border ) } );
		}

		width = box.r - box.l;
		if ( width < MIN_WIDTH || box.b - box.t < 1 ) {
			return { hidden: true };
		}

		// Wrappers that clip the snow too only limit how far it may reach.
		for ( i = 0; i < rec.clips.length; i++ ) {
			c = rec.clips[ i ];
			if ( c.clipsCap ) {
				p = paddingBox( c.node, c.cs );
				room.t = Math.min( room.t, box.t - p.t );
				room.l = Math.min( room.l, box.l - p.l );
				room.r = Math.min( room.r, p.r - box.r );
			}
		}

		// The visible corner is rounded by whichever box shares that corner.
		tl = { x: 0, y: 0 };
		tr = { x: 0, y: 0 };
		for ( i = 0; i < cands.length; i++ ) {
			radii = cands[ i ].radii;
			if ( near( cands[ i ].box.t, box.t ) ) {
				if ( near( cands[ i ].box.l, box.l ) ) {
					tl = maxRadius( tl, radii.tl );
				}
				if ( near( cands[ i ].box.r, box.r ) ) {
					tr = maxRadius( tr, radii.tr );
				}
			}
		}

		size = Math.max( MIN_SIZE, Math.min( rec.size, Math.floor( width * 0.16 ) ) );

		return {
			hidden: false,
			left: box.l,
			top: box.t,
			w: Math.round( width ),
			h: box.b - box.t,
			s: size,
			tl: { x: Math.min( tl.x, width / 2 ), y: Math.min( tl.y, box.b - box.t ) },
			tr: { x: Math.min( tr.x, width / 2 ), y: Math.min( tr.y, box.b - box.t ) },
			room: room,
		};
	}

	// ------------------------------------------------------------------
	// Drawing
	// ------------------------------------------------------------------

	// Support line: the element's top edge, around its rounded corners, with outward normals.
	function supportLine( g, step ) {
		var pts = [];
		var s = g.s;
		var squareL = g.tl.x < s * 0.25 || g.tl.y < s * 0.25;
		var squareR = g.tr.x < s * 0.25 || g.tr.y < s * 0.25;
		var ovL = squareL ? Math.max( 0, Math.min( s * 0.32, g.ovL ) ) : 0;
		var ovR = squareR ? Math.max( 0, Math.min( s * 0.32, g.ovR ) ) : 0;
		var x0 = squareL ? 0 : g.tl.x;
		var x1 = squareR ? g.w : g.w - g.tr.x;
		var n;
		var i;

		function arc( cx, cy, rx, ry, from, to ) {
			var len = ( Math.PI / 2 ) * Math.sqrt( ( rx * rx + ry * ry ) / 2 );
			var count = Math.max( 4, Math.ceil( ( len / step ) * 1.5 ) );
			var j;
			var th;
			var nx;
			var ny;
			var nl;

			for ( j = 0; j <= count; j++ ) {
				th = from + ( ( to - from ) * j ) / count;
				nx = Math.cos( th ) / rx;
				ny = Math.sin( th ) / ry;
				nl = Math.sqrt( nx * nx + ny * ny ) || 1;
				pts.push( { x: cx + rx * Math.cos( th ), y: cy + ry * Math.sin( th ), nx: nx / nl, ny: ny / nl, tip: 0 } );
			}
		}

		// Left: an overhanging lip past a square corner, or the rounded corner itself.
		if ( squareL ) {
			n = Math.max( 2, Math.ceil( ovL / step ) );
			for ( i = 0; i < n && ovL > 0.5; i++ ) {
				pts.push( { x: -ovL + ( ovL * i ) / n, y: 0, nx: 0, ny: -1, tip: 1 } );
			}
		} else {
			arc( g.tl.x, g.tl.y, g.tl.x, g.tl.y, Math.PI, Math.PI * 1.5 );
			pts.pop();
		}

		n = Math.max( 1, Math.ceil( ( x1 - x0 ) / step ) );
		for ( i = 0; i <= n; i++ ) {
			pts.push( { x: x0 + ( ( x1 - x0 ) * i ) / n, y: 0, nx: 0, ny: -1, tip: 0 } );
		}

		if ( squareR ) {
			n = Math.max( 2, Math.ceil( ovR / step ) );
			for ( i = 1; i <= n && ovR > 0.5; i++ ) {
				pts.push( { x: x1 + ( ovR * i ) / n, y: 0, nx: 0, ny: -1, tip: 1 } );
			}
		} else {
			pts.pop();
			arc( g.w - g.tr.x, g.tr.y, g.tr.x, g.tr.y, Math.PI * 1.5, Math.PI * 2 );
		}

		return {
			pts: pts,
			startX: squareL ? -ovL : 0,
			endX: squareR ? g.w + ovR : g.w,
			ovL: ovL,
			ovR: ovR,
		};
	}

	// Closed (or open) Catmull-Rom spline through the points, as SVG path data.
	function spline( pts, closed ) {
		var n = pts.length;
		var d;
		var i;
		var p0;
		var p1;
		var p2;
		var p3;

		if ( n < 2 ) {
			return '';
		}

		function at( i ) {
			if ( closed ) {
				return pts[ ( i + n ) % n ];
			}
			return pts[ Math.max( 0, Math.min( n - 1, i ) ) ];
		}

		d = 'M' + round1( pts[ 0 ].x ) + ' ' + round1( pts[ 0 ].y );
		for ( i = 0; i < ( closed ? n : n - 1 ); i++ ) {
			p0 = at( i - 1 );
			p1 = at( i );
			p2 = at( i + 1 );
			p3 = at( i + 2 );
			d += 'C' + round1( p1.x + ( p2.x - p0.x ) / 6 ) + ' ' + round1( p1.y + ( p2.y - p0.y ) / 6 ) +
				' ' + round1( p2.x - ( p3.x - p1.x ) / 6 ) + ' ' + round1( p2.y - ( p3.y - p1.y ) / 6 ) +
				' ' + round1( p2.x ) + ' ' + round1( p2.y );
		}

		return closed ? d + 'Z' : d;
	}

	/*
	 * Build the snow outline. Thickness above the edge and the droop over the front
	 * come from seeded noise; snow thins out on slopes (rounded corners) and ends in
	 * a rounded, slightly sagging lip past square corners.
	 */
	function buildShape( g, seed ) {
		var s = g.s;
		var step = Math.max( 3, Math.min( 9, s * 0.3 ) );
		var line = supportLine( g, step );
		var pts = line.pts;
		var upper = [];
		var lower = [];
		var ridge = [];
		var shift;
		var maxUp = 0;
		var first = -1;
		var last = -1;
		var i;
		var p;
		var x;
		var k;
		var end;
		var up;
		var dn;
		var sag;
		var tipDist;
		var lip;
		var mid;
		var half;

		for ( i = 0; i < pts.length; i++ ) {
			p = pts[ i ];
			x = p.x;

			// Snow sticks to flat surfaces and slides off steep ones.
			k = smoothstep( 0.45, 0.97, -p.ny );

			// Distance to the free end of the snow (past a square corner, or where a rounded corner gets too steep).
			tipDist = Math.min( x - line.startX, line.endX - x );
			end = Math.sqrt( clamp01( tipDist / ( s * 0.7 ) ) );
			if ( i === 0 || i === pts.length - 1 ) {
				end = 0;
			}
			lip = ( x < s * 0.7 && line.ovL > 0 ) || ( x > g.w - s * 0.7 && line.ovR > 0 );

			// Pillowy top: a slow swell, medium lumps and a little fine detail.
			up = s * ( 0.3 + 0.3 * noise( x / ( s * 4 ), seed ) + 0.14 * noise( x / ( s * 1.3 ), seed + 11 ) + 0.05 * noise( x / ( s * 0.6 ), seed + 17 ) );
			// Over the front: a thin rim with a few rounded clumps hanging lower.
			dn = s * ( 0.06 + 0.1 * noise( x / ( s * 2.5 ), seed + 23 ) + 0.3 * Math.pow( noise( x / ( s * 1.2 ), seed + 37 ), 2.5 ) );

			up *= Math.pow( k, 1.4 );
			dn *= k * k;

			// The lip past a square corner bends down under its own weight.
			sag = 0;
			if ( x < 0 && line.ovL > 0 ) {
				sag = s * 0.22 * Math.pow( -x / line.ovL, 1.5 );
			} else if ( x > g.w && line.ovR > 0 ) {
				sag = s * 0.22 * Math.pow( ( x - g.w ) / line.ovR, 1.5 );
			}

			if ( lip ) {
				// Rounded, blob-like end: shrink towards the middle of the layer, not towards the edge.
				mid = ( dn - up ) / 2;
				half = ( up + dn ) / 2 * end;
				upper.push( { x: x, y: p.y + mid - half + sag } );
				lower.push( { x: x, y: p.y + mid + half + sag } );
			} else {
				up *= end;
				dn *= end;
				upper.push( { x: x + p.nx * up, y: p.y + p.ny * up + sag } );
				lower.push( { x: x - p.nx * dn, y: p.y - p.ny * dn + sag } );
			}

			if ( up > maxUp ) {
				maxUp = up;
			}
			if ( up + dn > 0.05 ) {
				if ( first === -1 ) {
					first = i;
				}
				last = i;
			}
		}

		// Drop the bare part of rounded corners (zero thickness), keeping one point at each end.
		first = Math.max( 0, first - 1 );
		last = last === -1 ? upper.length - 1 : Math.min( upper.length - 1, last + 1 );
		upper = upper.slice( first, last + 1 );
		lower = lower.slice( first, last + 1 );

		for ( i = 1; i < upper.length - 1; i++ ) {
			if ( lower[ i ].y - upper[ i ].y > s * 0.45 ) {
				ridge.push( i );
			}
		}

		// No room above (a clipping wrapper that could not be stepped out of): tuck the snow inside.
		shift = Math.max( 0, maxUp - ( isFinite( g.roomT ) ? Math.max( 0, g.roomT ) : Infinity ) );
		if ( shift > 0 ) {
			for ( i = 0; i < upper.length; i++ ) {
				upper[ i ].y += shift;
				lower[ i ].y += shift;
			}
		}

		return {
			upper: upper,
			lower: lower,
			ridge: ridge,
		};
	}

	function bounds( list ) {
		var b = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
		var i;

		for ( i = 0; i < list.length; i++ ) {
			b.l = Math.min( b.l, list[ i ].x );
			b.r = Math.max( b.r, list[ i ].x );
			b.t = Math.min( b.t, list[ i ].y );
			b.b = Math.max( b.b, list[ i ].y );
		}

		return b;
	}

	function dot( x, y, r ) {
		return 'M' + round1( x - r ) + ' ' + round1( y ) + 'a' + r + ' ' + r + ' 0 1 0 ' + ( r * 2 ) + ' 0a' + r + ' ' + r + ' 0 1 0 ' + ( -r * 2 ) + ' 0';
	}

	// Full markup of one snow layer (all values are numbers generated here).
	function render( rec, g ) {
		var s = g.s;
		var shape = buildShape( g, rec.seed );
		var random = rng( rec.seed ^ 0x9e3779b9 );
		var outline = shape.upper.concat( shape.lower.slice( 1, -1 ).reverse() );
		var under = shape.lower.slice( 1, -1 );
		var b = bounds( outline );
		var pad = Math.ceil( s * 0.6 ) + 4;
		var id = rec.id;
		var d = spline( outline, true );
		var grain = '';
		var html;
		var count;
		var i;
		var j;
		var a;
		var t;
		var spark;
		var sparkSize;
		var top = b.t;
		var bottom = b.b;
		var vx;
		var vy;
		var vw;
		var vh;
		var region;

		// Fine grain inside the snow.
		count = shape.upper.length > 4 ? Math.round( g.w / 11 ) : 0;
		for ( i = 0; i < count; i++ ) {
			j = 1 + Math.floor( random() * ( shape.upper.length - 2 ) );
			a = shape.upper[ j ];
			t = shape.lower[ j ];
			if ( t.y - a.y < 3 ) {
				continue;
			}
			grain += dot(
				a.x + ( t.x - a.x ) * ( 0.25 + random() * 0.6 ) + ( random() - 0.5 ) * 3,
				a.y + ( t.y - a.y ) * ( 0.25 + random() * 0.6 ),
				round1( 0.3 + random() * 0.4 )
			);
		}

		vx = Math.floor( b.l - pad );
		vy = Math.floor( top - pad );
		vw = Math.ceil( b.r + pad ) - vx;
		vh = Math.ceil( bottom + pad ) - vy;

		// Blur regions cover the whole drawing (a thin path's own box would cut the blur off).
		region = ' filterUnits="userSpaceOnUse" x="' + vx + '" y="' + vy + '" width="' + vw + '" height="' + vh + '"';

		html = '<svg xmlns="http://www.w3.org/2000/svg" focusable="false" aria-hidden="true"' +
			' width="' + vw + '" height="' + vh + '" viewBox="' + vx + ' ' + vy + ' ' + vw + ' ' + vh + '"' +
			' style="left:' + vx + 'px;top:' + vy + 'px;width:' + vw + 'px;height:' + vh + 'px">' +
			'<defs>' +
			'<linearGradient id="' + id + 'g" gradientUnits="userSpaceOnUse" x1="0" y1="' + round1( top ) + '" x2="0" y2="' + round1( bottom ) + '">' +
			'<stop offset="0" class="' + CAP_CLASS + '__c1"/>' +
			'<stop offset=".5" class="' + CAP_CLASS + '__c2"/>' +
			'<stop offset="1" class="' + CAP_CLASS + '__c3"/>' +
			'</linearGradient>' +
			'<path id="' + id + 'p" d="' + d + '"/>' +
			'<clipPath id="' + id + 'c"><use href="#' + id + 'p"/></clipPath>' +
			'<filter id="' + id + 'b"' + region + '><feGaussianBlur stdDeviation="' + round1( s * 0.12 ) + '"/></filter>' +
			'<filter id="' + id + 'u"' + region + '><feGaussianBlur stdDeviation="' + round1( s * 0.11 ) + '"/></filter>' +
			'</defs>' +
			( g.shadow ? '<use href="#' + id + 'p" class="' + CAP_CLASS + '__cast" transform="translate(0 ' + round1( s * 0.12 ) + ')" filter="url(#' + id + 'b)"/>' : '' ) +
			'<use href="#' + id + 'p" fill="url(#' + id + 'g)"/>' +
			'<g clip-path="url(#' + id + 'c)">' +
			( under.length > 1 ? '<path class="' + CAP_CLASS + '__under" d="' + spline( under, false ) + '" stroke-width="' + round1( s * 0.42 ) + '" filter="url(#' + id + 'u)"/>' : '' ) +
			( grain ? '<path class="' + CAP_CLASS + '__grain" d="' + grain + '"/>' : '' ) +
			'</g>' +
			'<use href="#' + id + 'p" class="' + CAP_CLASS + '__edge"/>' +
			'</svg>';

		// Sparkles sit near the top of the snow.
		if ( g.sparkle && shape.ridge.length ) {
			count = Math.max( 2, Math.min( 12, Math.round( g.w / 90 ) ) );
			sparkSize = Math.max( 5, Math.round( s * 0.26 ) );
			for ( i = 0; i < count; i++ ) {
				j = shape.ridge[ Math.floor( ( ( i + 0.15 + random() * 0.7 ) / count ) * shape.ridge.length ) ];
				if ( j === undefined ) {
					continue;
				}
				a = shape.upper[ j ];
				t = shape.lower[ j ];
				spark = 0.12 + random() * 0.3;
				html += '<i class="' + SPARKLE_CLASS + '" style="left:' + round1( a.x + ( t.x - a.x ) * spark ) + 'px;top:' + round1( a.y + ( t.y - a.y ) * spark ) +
					'px;--fx-sc-sp:' + sparkSize + 'px;--fx-sc-delay:' + ( random() * 3 ).toFixed( 2 ) + 's;--fx-sc-dur:' + ( 2.2 + random() * 1.8 ).toFixed( 2 ) + 's"></i>';
			}
		}

		return html;
	}

	// ------------------------------------------------------------------
	// Layout
	// ------------------------------------------------------------------

	function geometryFor( rec, m ) {
		// Snow tucked inside a clipped top edge has no lip hanging over the sides.
		var tucked = isFinite( m.room.t ) && m.room.t < m.s * 0.8;

		return {
			w: m.w,
			s: m.s,
			tl: { x: Math.round( m.tl.x ), y: Math.round( m.tl.y ) },
			tr: { x: Math.round( m.tr.x ), y: Math.round( m.tr.y ) },
			ovL: tucked ? 0 : Math.floor( Math.min( m.room.l, 999 ) ),
			ovR: tucked ? 0 : Math.floor( Math.min( m.room.r, 999 ) ),
			roomT: isFinite( m.room.t ) ? Math.floor( m.room.t ) : Infinity,
			shadow: rec.shadow,
			sparkle: rec.sparkle,
		};
	}

	function keyOf( g ) {
		return [ g.w, g.s, g.tl.x, g.tl.y, g.tr.x, g.tr.y, Math.min( g.ovL, 99 ), Math.min( g.ovR, 99 ), isFinite( g.roomT ) ? Math.min( g.roomT, 999 ) : 'x' ].join( ',' );
	}

	function createCap( rec ) {
		var cap = document.createElement( 'span' );
		cap.className = CAP_CLASS + ( rec.shadow ? '' : ' ' + CAP_CLASS + '--flat' );
		cap.setAttribute( 'aria-hidden', 'true' );
		cap.style.cssText = 'position:absolute;display:block;left:0;top:0;height:0;margin:0;padding:0;border:0;visibility:hidden';
		rec.host.appendChild( cap );
		rec.cap = cap;
	}

	function hide( rec ) {
		if ( rec.cap && rec.cap.style.display !== 'none' ) {
			rec.cap.style.display = 'none';
		}
	}

	/*
	 * Lay out the given records in batches (all reads, then all writes) so the
	 * browser computes the layout only twice however many elements there are.
	 */
	function layout( list ) {
		var plans = [];
		var i;
		var rec;
		var m;
		var g;
		var key;
		var plan;
		var capBox;

		// 1. Read.
		for ( i = 0; i < list.length; i++ ) {
			rec = list[ i ];
			m = measure( rec );
			plans.push( m );
		}

		// 2. Write: create layers, redraw the ones whose shape changed.
		for ( i = 0; i < list.length; i++ ) {
			rec = list[ i ];
			m = plans[ i ];

			if ( ! m ) {
				continue;
			}
			if ( m.hidden ) {
				hide( rec );
				continue;
			}

			if ( ! rec.cap ) {
				createCap( rec );
			}
			if ( rec.cap.style.display === 'none' ) {
				rec.cap.style.display = 'block';
			}

			g = geometryFor( rec, m );
			key = keyOf( g );
			if ( key !== rec.key ) {
				rec.key = key;
				rec.cap.innerHTML = render( rec, g );
			}
			rec.cap.style.width = m.w + 'px';
		}

		// 3. Read where each layer currently is.
		for ( i = 0; i < list.length; i++ ) {
			rec = list[ i ];
			m = plans[ i ];
			plan = null;

			if ( m && ! m.hidden && rec.cap ) {
				capBox = rec.cap.getBoundingClientRect();
				plan = {
					x: m.left - capBox.left + ( parseFloat( rec.cap.style.left ) || 0 ),
					y: m.top - capBox.top + ( parseFloat( rec.cap.style.top ) || 0 ),
				};
			}
			plans[ i ] = plan;
		}

		// 4. Write the positions.
		for ( i = 0; i < list.length; i++ ) {
			plan = plans[ i ];
			if ( plan ) {
				rec = list[ i ];
				rec.cap.style.left = round1( plan.x ) + 'px';
				rec.cap.style.top = round1( plan.y ) + 'px';
				rec.cap.style.visibility = '';
			}
		}
	}

	function layoutAll() {
		state.frame = 0;
		layout( state.records.slice() );
	}

	function queueLayout() {
		if ( ! state.frame ) {
			state.frame = window.requestAnimationFrame( layoutAll );
		}
	}

	// Keep following elements while a transition or animation moves them (hover lifts, zooms, sliders).
	function followFrame() {
		state.followFrame = 0;
		layoutAll();
		if ( now() < state.followUntil && state.records.length ) {
			state.followFrame = window.requestAnimationFrame( followFrame );
		}
	}

	function affects( target ) {
		var i;
		var rec;

		if ( ! target || target.nodeType !== 1 ) {
			return false;
		}

		for ( i = 0; i < state.records.length; i++ ) {
			rec = state.records[ i ];
			if ( rec.cap && target !== rec.cap && target.contains( rec.el ) && ! target.contains( rec.cap ) ) {
				return true;
			}
			// A transition on the host or the element itself can also move or resize the visible box.
			if ( rec.cap && ( target === rec.el || target === rec.host ) ) {
				return true;
			}
		}

		return false;
	}

	function onMotion( event ) {
		var target = event.target;

		if ( target && target.closest && target.closest( '.' + CAP_CLASS ) ) {
			return;
		}
		if ( ! affects( target ) ) {
			return;
		}

		state.followUntil = Math.max( state.followUntil, now() + FOLLOW_MS );
		if ( ! state.followFrame ) {
			state.followFrame = window.requestAnimationFrame( followFrame );
		}
	}

	function onMotionEnd( event ) {
		if ( affects( event.target ) ) {
			queueLayout();
		}
	}

	function onScroll( event ) {
		// Only scrolling inside a box matters; the page scroll moves everything together.
		if ( event.target && event.target.nodeType === 1 && affects( event.target ) ) {
			queueLayout();
		}
	}

	var LISTENERS = [
		[ 'transitionrun', onMotion ],
		[ 'animationstart', onMotion ],
		[ 'transitionend', onMotionEnd ],
		[ 'transitioncancel', onMotionEnd ],
		[ 'animationend', onMotionEnd ],
		[ 'scroll', onScroll ],
	];

	function listen( on ) {
		var method = on ? 'addEventListener' : 'removeEventListener';
		var i;

		if ( on === state.listening ) {
			return;
		}
		state.listening = on;

		for ( i = 0; i < LISTENERS.length; i++ ) {
			document[ method ]( LISTENERS[ i ][ 0 ], LISTENERS[ i ][ 1 ], { capture: true, passive: true } );
		}
		window[ method ]( 'resize', queueLayout, { passive: true } );
		window[ method ]( 'load', queueLayout );
	}

	// ------------------------------------------------------------------
	// Attaching
	// ------------------------------------------------------------------

	function attach( el, cfg, forceMotion ) {
		if ( ! el || el.nodeType !== 1 || findRecord( el ) ) {
			return null;
		}
		if ( el.closest && el.closest( '.' + CAP_CLASS ) ) {
			return null;
		}
		if ( SKIP_TAGS.test( tagOf( el ) ) ) {
			return null;
		}

		uid++;

		var rec = {
			el: el,
			id: 'fxsc' + uid,
			seed: Math.floor( Math.random() * 2147483647 ),
			size: cfg.size,
			shadow: cfg.shadow,
			sparkle: cfg.sparkle && ( forceMotion || ! ( cfg.reducedMotion && prefersReducedMotion() ) ),
			host: null,
			clips: [],
			cap: null,
			key: '',
		};

		el.setAttribute( ON_ATTR, '1' );
		state.records.push( rec );

		if ( 'ResizeObserver' in window ) {
			if ( ! state.resizes ) {
				state.resizes = new window.ResizeObserver( queueLayout );
			}
			state.resizes.observe( el );
		}

		listen( true );

		return rec;
	}

	function observeHosts( list ) {
		var i;

		if ( ! state.resizes ) {
			return;
		}
		for ( i = 0; i < list.length; i++ ) {
			if ( list[ i ].host && ! list[ i ].hostObserved && list[ i ].host !== document.body ) {
				state.resizes.observe( list[ i ].host );
				list[ i ].hostObserved = true;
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
			// Another record may share the host; only stop watching it when none does.
			if ( rec.hostObserved && ! state.records.some( function ( other ) {
				return other.host === rec.host;
			} ) ) {
				state.resizes.unobserve( rec.host );
			}
		}

		if ( rec.cap && rec.cap.parentNode ) {
			rec.cap.parentNode.removeChild( rec.cap );
		}
		rec.el.removeAttribute( ON_ATTR );

		if ( ! state.records.length ) {
			listen( false );
		}
	}

	function query( selector ) {
		try {
			return Array.prototype.slice.call( document.querySelectorAll( selector ) );
		} catch ( e ) {
			return []; // Invalid selector.
		}
	}

	function attachAll( elements, cfg, forceMotion ) {
		var added = [];
		var rec;

		elements.forEach( function ( el ) {
			rec = attach( el, cfg, forceMotion );
			if ( rec ) {
				added.push( rec );
			}
		} );

		if ( added.length ) {
			layout( added );
			observeHosts( added );
		}

		return added.length;
	}

	function scan() {
		state.scanTimer = 0;
		if ( ! state.running ) {
			return;
		}

		// Drop snow whose element was removed or moved elsewhere, or whose layer was wiped out.
		state.records.slice().forEach( function ( rec ) {
			if ( ! rec.el.isConnected || ( rec.host && ! rec.host.contains( rec.el ) ) || ( rec.cap && rec.cap.parentNode !== rec.host ) ) {
				detach( rec );
			}
		} );

		attachAll( query( state.cfg.selector ), state.cfg, false );
	}

	function queueScan() {
		if ( ! state.scanTimer ) {
			state.scanTimer = window.setTimeout( scan, 100 );
		}
	}

	function isOwnNode( node ) {
		return node.nodeType === 1 && !! ( node.closest && node.closest( '.' + CAP_CLASS ) );
	}

	function onMutations( list ) {
		var i;
		var j;
		var node;

		for ( i = 0; i < list.length; i++ ) {
			// Changes inside a snow layer are this script redrawing it.
			if ( isOwnNode( list[ i ].target ) ) {
				continue;
			}
			for ( j = 0; j < list[ i ].addedNodes.length; j++ ) {
				node = list[ i ].addedNodes[ j ];
				if ( node.nodeType === 1 && ! isOwnNode( node ) ) {
					queueScan();
					return;
				}
			}
			for ( j = 0; j < list[ i ].removedNodes.length; j++ ) {
				if ( removalMatters( list[ i ].removedNodes[ j ] ) ) {
					queueScan();
					return;
				}
			}
		}
	}

	// A removed node took a decorated element or one of its snow layers with it.
	function removalMatters( node ) {
		var i;
		var rec;

		if ( node.nodeType !== 1 ) {
			return false;
		}
		for ( i = 0; i < state.records.length; i++ ) {
			rec = state.records[ i ];
			if ( node === rec.cap || node.contains( rec.el ) || ( rec.cap && node.contains( rec.cap ) ) ) {
				return true;
			}
		}
		return false;
	}

	// ------------------------------------------------------------------
	// Public API
	// ------------------------------------------------------------------

	function stop() {
		state.running = false;
		window.clearTimeout( state.scanTimer );
		state.scanTimer = 0;

		if ( state.frame ) {
			window.cancelAnimationFrame( state.frame );
			state.frame = 0;
		}
		if ( state.followFrame ) {
			window.cancelAnimationFrame( state.followFrame );
			state.followFrame = 0;
		}

		if ( state.mutations ) {
			state.mutations.disconnect();
			state.mutations = null;
		}

		state.records.slice().forEach( detach );

		if ( state.resizes ) {
			state.resizes.disconnect();
			state.resizes = null;
		}

		listen( false );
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

		if ( document.fonts && document.fonts.ready ) {
			document.fonts.ready.then( function () {
				if ( state.running ) {
					queueLayout();
				}
			} );
		}

		return true;
	}

	function resolve( target ) {
		if ( typeof target === 'string' ) {
			return query( target );
		}
		if ( target && typeof target.length === 'number' && ! target.nodeType ) {
			return Array.prototype.slice.call( target );
		}
		return [ target ];
	}

	// Put snow on specific element(s) right away — used by the settings page preview.
	function apply( target, config ) {
		return attachAll( resolve( target ), normalize( config ), true );
	}

	function remove( target ) {
		resolve( target ).forEach( function ( el ) {
			var rec = findRecord( el );
			if ( rec ) {
				detach( rec );
			}
		} );
	}

	// Re-measure every snow layer (for example after a theme changes its layout without resizing).
	function refresh() {
		state.records.forEach( function ( rec ) {
			rec.key = '';
		} );
		layoutAll();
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
		refresh: refresh,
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

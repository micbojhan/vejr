<!DOCTYPE html>
<?php
	function KiGridMaps($type) {
		$yyyymmdd = date("Ymd");
		$mm = date("m");
		$yyyy = date("Y");
		$url = 'https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/'.$type.'/interpolated_1/'.$yyyy.'/'.$mm.'/'.$yyyymmdd.'.png';
		return $url;
	}
?>
<html lang="en">
<head>
    <title>DMI MBH</title>
    <meta name="viewport" content="width=device-width" />
    <meta content="text/html; charset=utf-8" />
    <style>
        body {
            background: black;
			      transition: background .5s;
            margin: auto;
			    max-width: 700px;
			    width: 100%;
        }

        div {
            color: white;
            display: table;
            margin: auto;
        }
		object {
			width: 100%;
			height: 72vh;
		}
		iframe {
			width: 100%;
			height: 70vh;
		}
        img {
            width: 100%;
        }
         canvas {
                  width: 100%;
                  height: 70vh;
              }
    </style>
	<script>
		var colors = [
						'aqua',
						'black',
						'blue',
						'fuchsia',
						'gray',
						'green',
						'lime',
						'maroon',
						'navy',
						'olive',
						'purple',
						'red',
						'silver',
						'teal',
						'white',
						'yellow',
						'aliceblue',
						'antiquewhite',
						'aqua',
						'aquamarine',
						'azure',
						'beige',
						'bisque',
						'black',
						'blanchedalmond',
						'blue',
						'blueviolet',
						'brown',
						'burlywood',
						'cadetblue',
						'chartreuse',
						'chocolate',
						'coral',
						'cornflowerblue',
						'cornsilk',
						'crimson',
						'cyan',
						'darkblue',
						'darkcyan',
						'darkgoldenrod',
						'darkgray',
						'darkgreen',
						'darkkhaki',
						'darkmagenta',
						'darkolivegreen',
						'darkorange',
						'darkorchid',
						'darkred',
						'darksalmon',
						'darkseagreen',
						'darkslateblue',
						'darkslategray',
						'darkturquoise',
						'darkviolet',
						'deeppink',
						'deepskyblue',
						'dimgray',
						'dodgerblue',
						'firebrick',
						'floralwhite',
						'forestgreen',
						'fuchsia',
						'gainsboro',
						'ghostwhite',
						'gold',
						'goldenrod',
						'gray',
						'green',
						'greenyellow',
						'honeydew',
						'hotpink',
						'indianred',
						'indigo',
						'ivory',
						'khaki',
						'lavender',
						'lavenderblush',
						'lawngreen',
						'lemonchiffon',
						'lightblue',
						'lightcoral',
						'lightcyan',
						'lightgoldenrodyellow',
						'lightgreen',
						'lightgrey',
						'lightpink',
						'lightsalmon',
						'lightseagreen',
						'lightskyblue',
						'lightslategray',
						'lightsteelblue',
						'lightyellow',
						'lime',
						'limegreen',
						'linen',
						'magenta',
						'maroon',
						'mediumaquamarine',
						'mediumblue',
						'mediumorchid',
						'mediumpurple',
						'mediumseagreen',
						'mediumslateblue',
						'mediumspringgreen',
						'mediumturquoise',
						'mediumvioletred',
						'midnightblue',
						'mintcream',
						'mistyrose',
						'moccasin',
						'navajowhite',
						'navy',
						'navyblue',
						'oldlace',
						'olive',
						'olivedrab',
						'orange',
						'orangered',
						'orchid',
						'palegoldenrod',
						'palegreen',
						'paleturquoise',
						'palevioletred',
						'papayawhip',
						'peachpuff',
						'peru',
						'pink',
						'plum',
						'powderblue',
						'purple',
						'red',
						'rosybrown',
						'royalblue',
						'saddlebrown',
						'salmon',
						'sandybrown',
						'seagreen',
						'seashell',
						'sienna',
						'silver',
						'skyblue',
						'slateblue',
						'slategray',
						'snow',
						'springgreen',
						'steelblue',
						'tan',
						'teal',
						'thistle',
						'tomato',
						'turquoise',
						'violet',
						'wheat',
						'white',
						'whitesmoke',
						'yellow',
						'yellowgreen'];
		var active = 0;
		setInterval(function(){
		    // var x = Math.floor(Math.random() * 256);
			// var y = Math.floor(Math.random() * 256);
			// var z = Math.floor(Math.random() * 256);
			// var bgColor = "rgb(" + x + "," + y + "," + z + ")";
			var random = Math.floor(Math.random() * colors.length);
			document.querySelector('body').style.background = colors[random];
		}, 5000);
	</script>
</head>

<body>
    <!-- <img src="https://www.yr.no/sted/Danmark/Midtjylland/%C3%85rhus/meteogram.png" /> -->
    <!-- <img src="https://weatherimages.tv2a.dk/dkkort_large.jpg" /> -->
    <!--<img src="https://meteorolog.dk/mtp/img/radar2.gif" />-->
    <!--<img src="https://weatherimages.tv2.dk/dkkort_large.jpg" />-->
    <!-- <img src="http://servlet.dmi.dk/byvejr/servlet/byvejr_dag1?by=8000&mode=long" />-->
    <img src="https://www.yr.no/nb/innhold/2-2624652/meteogram.svg" />
    <img src="https://servlet.dmi.dk/byvejr/servlet/world_image?city=2624652&mode=dag1_2" />

    <img src="https://servlet.dmi.dk/byvejr/servlet/byvejr?by=8000&tabel=dag3_9" />
    <img src="https://servlet.dmi.dk/byvejr/servlet/byvejr?by=8000&tabel=dag10_15" />
    <img src="https://servlet.dmi.dk/byvejr/servlet/byvejr?region=3&tabel=dag7_15&eps=false" />
    <img src="https://www.dmi.dk/dmidk_byvejrWS/rest/image/gif/Radar/" />
    <img src="https://www.dmi.dk/dmidk_byvejrWS/rest/image/png/Lufttryk" />
    <img src="https://www.dmi.dk/dmidk_byvejrWS/rest/image/png/polarsat" />


    <object data="https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-2624652/Danmark/Region%20Midtjylland/%C3%85rhus/%C3%85rhus" type="application/pdf">
      <iframe src="https://docs.google.com/gview?url=https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-2624652/Danmark/Region%20Midtjylland/%C3%85rhus/%C3%85rhus&embedded=true" frameborder="0">
      </iframe>
    </object>

<!--
    <div id="prectype-nowcastRadar-text"></div>
    <img id="prectype-nowcastRadar-img" alt="" />
    <canvas id="prectype-nowcastRadar-canvas">
    Your browser does not support the HTML canvas tag.
    </canvas>

    <div id="precip_eu-text"></div>
    <img id="precip_eu-img" alt="" />
    <canvas id="precip_eu-canvas">
    Your browser does not support the HTML canvas tag.
    </canvas>

    <div id="sattest-text"></div>
    <img id="sattest-img" alt="" />
    <canvas id="sattest-canvas">
    Your browser does not support the HTML canvas tag.
    </canvas>
-->
    <!--
    Nedbør /fileadmin/tkdata/KlGridDK/grid_maps/day/601/interpolated_1/2025/07/20250720.png

    Middeltemperatur - https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/101/interpolated_1/2025/07/20250720.png
    Maksimumtemperatur - https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/112/interpolated_1/2025/07/20250720.png
    Minimumtemperatur - /fileadmin/tkdata/KlGridDK/grid_maps/day/122/interpolated_1/2025/07/20250720.png

    Luftfugtighed - /fileadmin/tkdata/KlGridDK/grid_maps/day/201/interpolated_1/2025/07/20250720.png
    Lufttryk - /fileadmin/tkdata/KlGridDK/grid_maps/day/401/interpolated_1/2025/07/20250720.png

    Middelvind - /fileadmin/tkdata/KlGridDK/grid_maps/day/301/interpolated_1/2025/07/20250720.png
    Højeste middelvind - /fileadmin/tkdata/KlGridDK/grid_maps/day/302/interpolated_1/2025/07/20250720.png
    Højeste vindstød - /fileadmin/tkdata/KlGridDK/grid_maps/day/305/interpolated_1/2025/07/20250720.png

    Vindretning    /fileadmin/tkdata/KlGridDK/grid_maps/day/371/interpolated_1/2025/07/20250720.png
    Solskin - /fileadmin/tkdata/KlGridDK/grid_maps/day/504/interpolated_1/2025/07/20250720.png
    Tørkeindeks /fileadmin/tkdata/KlGridDK/grid_maps/day/212/interpolated_1/2025/07/20250720.png

    Lyn /fileadmin/tkdata/KlGridDK/grid_maps/day/680/interpolated_1/2025/07/20250720.png
    -->
    <!--Nedbør-->
    <img src="<?= KiGridMaps('601') ?>" />
    <!-- Tørkeindeks -->
    <img src="<?= KiGridMaps('212') ?>" />
    <!-- Temperatur -->
    <img src="<?= KiGridMaps('101') ?>" />
    <img src="<?= KiGridMaps('112') ?>" />
    <img src="<?= KiGridMaps('122') ?>" />
    <!-- Luftfugtighed -->
    <img src="<?= KiGridMaps('201') ?>" />
    <!-- Lufttryk -->
    <img src="<?= KiGridMaps('401') ?>" />
    <!-- Vind -->
    <img src="<?= KiGridMaps('301') ?>" />
    <img src="<?= KiGridMaps('302') ?>" />
    <img src="<?= KiGridMaps('305') ?>" />
    <!--Vindretning -->
    <img src="<?= KiGridMaps('371') ?>" />
    <!-- Solskin -->
    <img src="<?= KiGridMaps('504') ?>" />
    <!-- Lyn -->
    <img src="<?= KiGridMaps('680') ?>" />
    <div id="hidden" style="display: none;"></div>
</body>

</html>
<!--
<script type="text/javascript" language="javascript">
    const downloadData = async () => {
        // const response = await fetch('http://localhost/dmi/backend.php');
        const response = await fetch('https://dmi.bojsen-hansen.dk/backend.php');
        const myJson = await response.json();
//         createImgs(myJson.merged.urls);
//         createImgs(myJson.precipEu.urls);
//         createImgs(myJson.sattest.urls);
        startAnimation(myJson.merged);
        startAnimation(myJson.precipEu);
        startAnimation(myJson.sattest);
    }

    const createImgs = (array) => {
        const createImg = (item, index) => {
            var img = document.createElement("img");
            img.height = "0";
            img.width = "0";
            img.src = item
            var src = document.getElementById("hidden");
            src.appendChild(img);
        }
        array.forEach(createImg);
        //array.find((element) => createImg(element, 0));
    }

    const stopAnimation = (id) => {
        clearInterval(id);
    }

    const startAnimation = (data) => {
        var name = data.name;
        var count = data.urls.length;
        var urls = data.urls;
        var times = data.dates;
        var counter = 1;

        var text = document.getElementById(name + '-text');
        //var image = document.getElementById(name + '-img');
        var canvas = document.getElementById(name + '-canvas');
        var canvasContext = canvas.getContext("2d");
        var animationId = setInterval(animation, 5000);

        function animation() {
            text.innerHTML = times[counter - 1];
            // image.src = urls[counter - 1];
            var img = document.createElement("img");
            img.height = "70vh";
            img.width = "70vh";
            img.src = urls[counter - 1];
            canvasContext.drawImage(img,10,10);
            if (counter < count) {
                counter++;
            } else {
                counter = 1;
            }
        }

        return animationId;
    }

    downloadData();
</script>
-->

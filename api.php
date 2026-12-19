<?php
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: public, max-age=300');

$cacheDirectory = __DIR__ . '/cache';
$cacheFile = $cacheDirectory . '/dmi-weather.json';
$cacheSeconds = 300;

function fetchJson($url) {
    $context = stream_context_create([
        'http' => [
            'method' => 'GET',
            'timeout' => 20,
            'header' => "Accept: application/geo+json, application/json\r\n" .
                        "User-Agent: Vejr-lokal-dashboard/1.0\r\n",
        ],
    ]);

    $response = @file_get_contents($url, false, $context);
    if ($response === false) {
        return null;
    }

    $data = json_decode($response, true);
    return is_array($data) ? $data : null;
}

function firstObservation($parameterId, $stationId = '06143') {
    $url = 'https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?' .
        http_build_query([
            'stationId' => $stationId,
            'parameterId' => $parameterId,
            'limit' => 100,
            'sortorder' => 'observed,DESC',
        ]);

    $data = fetchJson($url);
    if (!$data || empty($data['features'])) {
        return null;
    }

    $feature = $data['features'][0];
    $properties = $feature['properties'] ?? [];
    $value = $properties['value'] ?? null;
    if (is_string($value)) {
        $normalizedValue = str_replace(',', '.', trim($value));
        if (is_numeric($normalizedValue)) {
            $value = (float) $normalizedValue;
        }
    }
    return [
        'value' => $value,
        'observed' => $properties['observed'] ?? null,
        'stationId' => $properties['stationId'] ?? null,
    ];
}

if (!is_dir($cacheDirectory)) {
    mkdir($cacheDirectory, 0775, true);
}

if (is_file($cacheFile) && (time() - filemtime($cacheFile) < $cacheSeconds)) {
    readfile($cacheFile);
    exit;
}

$observations = [
    'temp_dry' => firstObservation('temp_dry'),
    'precip_past1h' => firstObservation('precip_past1h', '06051'),
    'humidity' => firstObservation('humidity'),
    'pressure' => firstObservation('pressure'),
    'wind_speed' => firstObservation('wind_speed'),
    'wind_dir' => firstObservation('wind_dir'),
];

$forecastUrl = 'https://api.met.no/weatherapi/locationforecast/2.0/compact?' .
    http_build_query([
        'lat' => '56.1572',
        'lon' => '10.2108',
    ]);

$forecastData = fetchJson($forecastUrl);
$forecast = [];
if ($forecastData && !empty($forecastData['properties']['timeseries'])) {
    $count = 0;
    foreach ($forecastData['properties']['timeseries'] as $series) {
        $time = $series['time'] ?? null;
        $data = $series['data']['instant']['details'] ?? [];
        $nextHour = $series['data']['next_1_hours']['details'] ?? [];
        if ($time === null) {
            continue;
        }
        $forecast[] = [
            'time' => $time,
            'temperature' => $data['air_temperature'] ?? null,
            'windSpeed' => $data['wind_speed'] ?? null,
            'windDirection' => $data['wind_from_direction'] ?? null,
            'humidity' => $data['relative_humidity'] ?? null,
            'pressure' => $data['air_pressure_at_sea_level'] ?? null,
            'precipitation' => $nextHour['precipitation_amount'] ?? 0,
        ];

        $count++;
        if ($count >= 8) {
            break;
        }
    }
}

$payload = [
    'observations' => $observations,
    'forecast' => $forecast,
    'updatedAt' => gmdate('c'),
];

$json = json_encode($payload, JSON_UNESCAPED_UNICODE);
if ($json === false) {
    $json = json_encode(['error' => 'Kunne ikke formatere vejrdata']);
}

file_put_contents($cacheFile, $json, LOCK_EX);
echo $json;

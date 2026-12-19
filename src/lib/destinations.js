const aarhus = {
  name: 'Aarhus',
  id: '2624652',
  pdf: 'https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-2624652/Danmark/Region%20Midtjylland/%C3%85rhus/%C3%85rhus'
};

export const destinations = {
  ferie: {
    name: 'Ferie',
    places: [
      { name: 'Firenze', id: '3176959' },
      { name: 'Venedig', id: '3164603' },
      aarhus,
      { name: 'Tórshavn', id: '2611396' }
    ]
  },
  athen: {
    name: 'Athen',
    places: [{ name: 'Athen', id: '264371' }, aarhus]
  },
  mallorca: {
    name: 'Mallorca',
    places: [{ name: 'Felanitx, Mallorca', id: '2517750' }, aarhus]
  },
  japan: {
    name: 'Japan',
    places: [
      { name: 'Tokyo', id: '1850147', pdf: 'https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-1850147/Japan/Tokyo%20Prefecture/Tokyo' },
      { name: 'Osaka', id: '1853909', pdf: 'https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-1853909/Japan/%C5%8Csaka-fu/Osaka-shi/Osaka' },
      { name: 'Hiroshima', id: '1862415', pdf: 'https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-1862415/Japan/Hiroshima-ken/Hiroshima-shi/Hiroshima' },
      { name: 'Nagoya', id: '1856057', pdf: 'https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-1856057/Japan/Aichi-ken/Nagoya-shi/Nagoya' }
    ]
  }
};

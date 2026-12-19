// 50 cities across the world's hot and humid belts, both hemispheres. Single source of truth for app.js and api/world.js.
(function (root) {
  const CITIES = [
    ['Dubai', 'UAE', 25.20, 55.27], ['Doha', 'Qatar', 25.29, 51.53], ['Kuwait City', 'Kuwait', 29.38, 47.99], ['Riyadh', 'Saudi Arabia', 24.71, 46.68],
    ['Jeddah', 'Saudi Arabia', 21.49, 39.19], ['Karachi', 'Pakistan', 24.86, 67.01], ['Mumbai', 'India', 19.08, 72.88], ['Delhi', 'India', 28.61, 77.21],
    ['Kolkata', 'India', 22.57, 88.36], ['Chennai', 'India', 13.08, 80.27], ['Dhaka', 'Bangladesh', 23.81, 90.41], ['Colombo', 'Sri Lanka', 6.93, 79.86],
    ['Yangon', 'Myanmar', 16.84, 96.17], ['Bangkok', 'Thailand', 13.76, 100.50], ['Ho Chi Minh City', 'Vietnam', 10.82, 106.63], ['Manila', 'Philippines', 14.60, 120.98],
    ['Jakarta', 'Indonesia', -6.21, 106.85], ['Singapore', 'Singapore', 1.29, 103.85], ['Kuala Lumpur', 'Malaysia', 3.14, 101.69], ['Hong Kong', 'China', 22.32, 114.17],
    ['Shanghai', 'China', 31.23, 121.47], ['Tokyo', 'Japan', 35.68, 139.69], ['Darwin', 'Australia', -12.46, 130.84], ['Brisbane', 'Australia', -27.47, 153.03],
    ['Perth', 'Australia', -31.95, 115.86], ['Port Moresby', 'Papua New Guinea', -9.44, 147.18], ['Lagos', 'Nigeria', 6.45, 3.39], ['Accra', 'Ghana', 5.60, -0.19],
    ['Kinshasa', 'DR Congo', -4.44, 15.27], ['Dar es Salaam', 'Tanzania', -6.79, 39.21], ['Mombasa', 'Kenya', -4.04, 39.67], ['Khartoum', 'Sudan', 15.50, 32.56],
    ['Cairo', 'Egypt', 30.04, 31.24], ['Durban', 'South Africa', -29.86, 31.02], ['Maputo', 'Mozambique', -25.97, 32.57], ['Dakar', 'Senegal', 14.72, -17.47],
    ['Lima', 'Peru', -12.05, -77.04], ['Rio de Janeiro', 'Brazil', -22.91, -43.17], ['Manaus', 'Brazil', -3.12, -60.02], ['Recife', 'Brazil', -8.05, -34.88],
    ['Asunción', 'Paraguay', -25.26, -57.58], ['Buenos Aires', 'Argentina', -34.60, -58.38], ['Guayaquil', 'Ecuador', -2.17, -79.92], ['Barranquilla', 'Colombia', 10.96, -74.80],
    ['Panama City', 'Panama', 8.98, -79.52], ['Havana', 'Cuba', 23.11, -82.37], ['Mérida', 'Mexico', 20.97, -89.59], ['Miami', 'USA', 25.76, -80.19],
    ['Houston', 'USA', 29.76, -95.37], ['Phoenix', 'USA', 33.45, -112.07]
  ];
  if (typeof module !== 'undefined' && module.exports) module.exports = CITIES; else root.HG_CITIES = CITIES;
})(typeof self !== 'undefined' ? self : this);

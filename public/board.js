// Shared board data: loaded by the server (require) and the browser (<script>).
(function (root) {
  const GROUPS = {
    brown: '#8B4513', lightblue: '#87CEEB', pink: '#D93A96', orange: '#F7941D',
    red: '#ED1B24', yellow: '#FEF200', green: '#1FB25A', darkblue: '#0072BB'
  };

  const P = (name, group, price, rent, house) => ({ type: 'property', name, group, price, rent, house });
  const R = (name) => ({ type: 'rail', name, price: 200 });
  const U = (name) => ({ type: 'utility', name, price: 150 });

  const SPACES = [
    { type: 'go', name: 'GO' },
    P('Mediterranean Avenue', 'brown', 60, [2, 10, 30, 90, 160, 250], 50),
    { type: 'community', name: 'Community Chest' },
    P('Baltic Avenue', 'brown', 60, [4, 20, 60, 180, 320, 450], 50),
    { type: 'tax', name: 'Income Tax', amount: 200 },
    R('Reading Railroad'),
    P('Oriental Avenue', 'lightblue', 100, [6, 30, 90, 270, 400, 550], 50),
    { type: 'fortune', name: 'Chance' },
    P('Vermont Avenue', 'lightblue', 100, [6, 30, 90, 270, 400, 550], 50),
    P('Connecticut Avenue', 'lightblue', 120, [8, 40, 100, 300, 450, 600], 50),
    { type: 'jail', name: 'Jail / Just Visiting' },
    P('St. Charles Place', 'pink', 140, [10, 50, 150, 450, 625, 750], 100),
    U('Electric Company'),
    P('States Avenue', 'pink', 140, [10, 50, 150, 450, 625, 750], 100),
    P('Virginia Avenue', 'pink', 160, [12, 60, 180, 500, 700, 900], 100),
    R('Pennsylvania Railroad'),
    P('St. James Place', 'orange', 180, [14, 70, 200, 550, 750, 950], 100),
    { type: 'community', name: 'Community Chest' },
    P('Tennessee Avenue', 'orange', 180, [14, 70, 200, 550, 750, 950], 100),
    P('New York Avenue', 'orange', 200, [16, 80, 220, 600, 800, 1000], 100),
    { type: 'parking', name: 'Free Parking' },
    P('Kentucky Avenue', 'red', 220, [18, 90, 250, 700, 875, 1050], 150),
    { type: 'fortune', name: 'Chance' },
    P('Indiana Avenue', 'red', 220, [18, 90, 250, 700, 875, 1050], 150),
    P('Illinois Avenue', 'red', 240, [20, 100, 300, 750, 925, 1100], 150),
    R('B&O Railroad'),
    P('Atlantic Avenue', 'yellow', 260, [22, 110, 330, 800, 975, 1150], 150),
    P('Ventnor Avenue', 'yellow', 260, [22, 110, 330, 800, 975, 1150], 150),
    U('Water Works'),
    P('Marvin Gardens', 'yellow', 280, [24, 120, 360, 850, 1025, 1200], 150),
    { type: 'gotojail', name: 'Go To Jail' },
    P('Pacific Avenue', 'green', 300, [26, 130, 390, 900, 1100, 1275], 200),
    P('North Carolina Avenue', 'green', 300, [26, 130, 390, 900, 1100, 1275], 200),
    { type: 'community', name: 'Community Chest' },
    P('Pennsylvania Avenue', 'green', 320, [28, 150, 450, 1000, 1200, 1400], 200),
    R('Short Line'),
    { type: 'fortune', name: 'Chance' },
    P('Park Place', 'darkblue', 350, [35, 175, 500, 1100, 1300, 1500], 200),
    { type: 'tax', name: 'Luxury Tax', amount: 100 },
    P('Boardwalk', 'darkblue', 400, [50, 200, 600, 1400, 1700, 2000], 200)
  ];

  const FORTUNE = [
    { text: 'Advance to GO. Collect $200.', kind: 'moveTo', to: 0 },
    { text: 'Take a trip to Illinois Avenue. Collect $200 if you pass GO.', kind: 'moveTo', to: 24 },
    { text: 'Head over to St. Charles Place. Collect $200 if you pass GO.', kind: 'moveTo', to: 11 },
    { text: 'Stroll up to Boardwalk.', kind: 'moveTo', to: 39 },
    { text: 'Advance to the nearest railroad. If owned, pay the owner double rent.', kind: 'nearestRail' },
    { text: 'Advance to the nearest railroad. If owned, pay the owner double rent.', kind: 'nearestRail' },
    { text: 'Advance to the nearest utility. If owned, pay 10× your dice roll.', kind: 'nearestUtility' },
    { text: 'Your bank pays you a $50 dividend.', kind: 'collect', amount: 50 },
    { text: 'Get Out of Jail Free. Keep this card until needed.', kind: 'jailCard' },
    { text: 'Go back 3 spaces.', kind: 'back', amount: 3 },
    { text: 'Go directly to Jail. Do not pass GO.', kind: 'jail' },
    { text: 'Property upkeep: pay $25 per house and $100 per hotel.', kind: 'repairs', house: 25, hotel: 100 },
    { text: 'Speeding ticket. Pay $15.', kind: 'pay', amount: 15 },
    { text: 'Take a ride on the Reading Railroad. Collect $200 if you pass GO.', kind: 'moveTo', to: 5 },
    { text: 'You were voted board chair. Pay each player $50.', kind: 'payEach', amount: 50 },
    { text: 'Your construction loan matures. Collect $150.', kind: 'collect', amount: 150 }
  ];

  const COMMUNITY = [
    { text: 'Advance to GO. Collect $200.', kind: 'moveTo', to: 0 },
    { text: 'Bank error in your favor. Collect $200.', kind: 'collect', amount: 200 },
    { text: 'Dentist bill. Pay $50.', kind: 'pay', amount: 50 },
    { text: 'You sell some shares. Collect $50.', kind: 'collect', amount: 50 },
    { text: 'Get Out of Jail Free. Keep this card until needed.', kind: 'jailCard' },
    { text: 'Go directly to Jail. Do not pass GO.', kind: 'jail' },
    { text: 'Vacation fund pays out. Collect $100.', kind: 'collect', amount: 100 },
    { text: 'Tax refund. Collect $20.', kind: 'collect', amount: 20 },
    { text: "It's your birthday! Collect $10 from every player.", kind: 'collectEach', amount: 10 },
    { text: 'Insurance policy pays out. Collect $100.', kind: 'collect', amount: 100 },
    { text: 'Emergency room visit. Pay $100.', kind: 'pay', amount: 100 },
    { text: 'Tuition is due. Pay $50.', kind: 'pay', amount: 50 },
    { text: 'Freelance gig pays $25.', kind: 'collect', amount: 25 },
    { text: 'Street repairs: pay $40 per house and $115 per hotel.', kind: 'repairs', house: 40, hotel: 115 },
    { text: 'Second place in a talent show. Collect $10.', kind: 'collect', amount: 10 },
    { text: 'A distant relative leaves you $100.', kind: 'collect', amount: 100 }
  ];


  const CHARACTERS = [
    { id: 'zeus', name: 'Zeus', emoji: '⚡', group: 'Ancient Greece', art: 'pieces/zeus.svg' },
    { id: 'athena', name: 'Athena', emoji: '🦉', group: 'Ancient Greece', art: 'pieces/athena.svg' },
    { id: 'poseidon', name: 'Poseidon', emoji: '🔱', group: 'Ancient Greece', art: 'pieces/poseidon.svg' },
    { id: 'hades', name: 'Hades', emoji: '💀', group: 'Ancient Greece', art: 'pieces/hades.svg' },
    { id: 'apollo', name: 'Apollo', emoji: '☀️', group: 'Ancient Greece', art: 'pieces/apollo.svg' },
    { id: 'ares', name: 'Ares', emoji: '🛡️', group: 'Ancient Greece', art: 'pieces/ares.svg' },
    { id: 'medusa', name: 'Medusa', emoji: '🐍', group: 'Ancient Greece', art: 'pieces/medusa.svg' },
    { id: 'hercules', name: 'Hercules', emoji: '🦁', group: 'Ancient Greece', art: 'pieces/hercules.svg' },
    { id: 'naruto', name: 'Naruto', emoji: '🍥', group: 'Naruto' },
    { id: 'sasuke', name: 'Sasuke', emoji: '👁️', group: 'Naruto' },
    { id: 'kakashi', name: 'Kakashi', emoji: '📕', group: 'Naruto' },
    { id: 'sakura', name: 'Sakura', emoji: '🌸', group: 'Naruto' },
    { id: 'itachi', name: 'Itachi', emoji: '🪶', group: 'Naruto' },
    { id: 'gaara', name: 'Gaara', emoji: '⏳', group: 'Naruto' },
    { id: 'jiraiya', name: 'Jiraiya', emoji: '🐸', group: 'Naruto' },
    { id: 'rocklee', name: 'Rock Lee', emoji: '🥋', group: 'Naruto' },
    { id: 'luffy', name: 'Luffy', emoji: '👒', group: 'One Piece' },
    { id: 'zoro', name: 'Zoro', emoji: '⚔️', group: 'One Piece' },
    { id: 'nami', name: 'Nami', emoji: '🍊', group: 'One Piece' },
    { id: 'sanji', name: 'Sanji', emoji: '🍳', group: 'One Piece' },
    { id: 'chopper', name: 'Chopper', emoji: '🦌', group: 'One Piece' },
    { id: 'usopp', name: 'Usopp', emoji: '🎯', group: 'One Piece' },
    { id: 'robin', name: 'Robin', emoji: '📚', group: 'One Piece' },
    { id: 'ace', name: 'Ace', emoji: '🔥', group: 'One Piece' },
    { id: 'sauvage', name: 'Dior Sauvage', emoji: '🧴', group: 'Specials' },
    { id: 'yerba', name: 'Yerba Madre Berry Lemonade', emoji: '🍋', group: 'Specials' }
  ];

  const data = { GROUPS, SPACES, FORTUNE, COMMUNITY, CHARACTERS, START_CASH: 1500, GO_SALARY: 200, JAIL_FINE: 50 };
  if (typeof module !== 'undefined' && module.exports) module.exports = data;
  else root.BOARD = data;
})(this);

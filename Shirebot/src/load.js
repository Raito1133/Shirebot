// Importing a module registers its commands and component handlers.
['./commands/moderation', './commands/server', './commands/utility', './commands/config',
  './community/embeds', './community/greet', './community/tickets', './community/roles',
  './community/giveaway', './community/starboard', './community/confession', './automod', './voice'].forEach((m) => require(m));

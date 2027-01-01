FROM php:8.2-apache

RUN apt-get update && apt-get install -y --no-install-recommends libzip-dev ca-certificates curl \
    && docker-php-ext-install pdo pdo_mysql zip \
    && rm -rf /var/lib/apt/lists/*

# Node.js for the assistant MCP server (assistant/mcp-server.mjs is spawned
# by OpenCode runs), copied from the official node image.
COPY --from=node:24-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:24-bookworm-slim /usr/local/lib/node_modules /usr/local/lib/node_modules

# OpenCode CLI v2 via npm (its postinstall fetches the platform binary).
# Installed "blind": correctness is only checked by the build-time
# `opencode --version` below, not at authoring time.
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && npm install -g @opencode/cli@2 \
    && opencode --version

RUN a2enmod rewrite headers

COPY config/php.ini /usr/local/etc/php/conf.d/custom.ini

# display_errors=Off in php.ini requires a log writable by www-data.
RUN : > /var/log/php_errors.log \
    && chown www-data:www-data /var/log/php_errors.log \
    && chmod 0640 /var/log/php_errors.log

# Shared game content needs other-write (0777 dirs, 0666 files);
# private db/ stores set 0600/0700 explicitly in api/store-write.php.
RUN printf 'umask 0000\n' >> /etc/apache2/envvars

# Pre-create /var/www/html/db so the first kusya_db volume mount inherits www-data 0700.
RUN install -d -o www-data -g www-data -m 0700 /var/www/html/db \
    && chown -R www-data:www-data /var/www/html \
    && chown www-data:www-data /var/www
WORKDIR /var/www/html

EXPOSE 80

FROM php:8.2-apache

RUN apt-get update && apt-get install -y --no-install-recommends libzip-dev \
    && docker-php-ext-install pdo pdo_mysql zip \
    && rm -rf /var/lib/apt/lists/*
RUN a2enmod rewrite headers

COPY config/php.ini /usr/local/etc/php/conf.d/custom.ini

RUN chown -R www-data:www-data /var/www/html
WORKDIR /var/www/html

EXPOSE 80